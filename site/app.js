const form = document.querySelector("#generator");
const description = document.querySelector("#description");
const image = document.querySelector("#image");
const preview = document.querySelector("#preview");
const thumbnail = document.querySelector("#thumbnail");
const exampleHint = document.querySelector("#example-hint");
const clarify = document.querySelector("#clarify");
const question = document.querySelector("#question");
const answer = document.querySelector("#answer");
const submit = document.querySelector("#submit");
const quotaLabel = document.querySelector("#quota");
const output = document.querySelector("#output");
const variants = document.querySelector("#variants");
const variantTemplate = document.querySelector("#variant-template");
const errorLabel = document.querySelector("#error");
const copyState = document.querySelector("#copy-state");
const sample = document.querySelector("#example");
const removeImage = document.querySelector("#remove-image");
const api = window.VLA_API_URL?.replace(/\/+$/, "");
const variantLabels = { concise: "简洁版", standard: "标准版", detailed: "详细版" };
const exampleScene = "assets/vla-bottle-scene.jpg";
const exampleTask = "把白碟旁边那瓶拿起来，放进灰托盘，挪的时候别让瓶子歪了。";

let browserId = crypto.randomUUID();
try {
  const previous = localStorage.getItem("vla-browser-id");
  if (/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(previous)) {
    browserId = previous;
  }
  localStorage.setItem("vla-browser-id", browserId);
} catch {
  // Visitors who block storage still get an ID for the current page.
}

const accessHeaders = { "X-VLA-Browser": browserId };
let imageUrl;
let exampleSelected = false;
let conversation = [];
let pending = false;
let exhausted = false;
let resetTimer;

function showError(message = "") {
  errorLabel.textContent = message;
  errorLabel.hidden = !message;
}

function updateControls() {
  submit.disabled = pending || exhausted || !api;
  submit.textContent = pending ? "生成中…" : clarify.hidden ? "生成 Prompt" : "补充并生成";
  for (const control of [description, image, answer, sample, removeImage]) {
    control.disabled = pending;
  }
}

function updateQuota(quota) {
  exhausted = quota.blocked === "browser" || quota.blocked === "site";
  quotaLabel.textContent = quota.blocked === "site"
    ? "全站今日额度已用完 · 北京时间 00:00 重置"
    : `此浏览器今日剩余 ${quota.remaining} 次 · 北京时间 00:00 重置`;
  clearTimeout(resetTimer);
  const resetDelay = Date.parse(quota.resetAt) - Date.now();
  if (resetDelay > 0 && resetDelay <= 86_400_000) {
    resetTimer = setTimeout(readQuota, resetDelay + 1000);
  }
  updateControls();
}

async function readQuota() {
  if (!api) {
    quotaLabel.textContent = "生成服务尚未配置。";
    updateControls();
    return;
  }
  try {
    const response = await fetch(`${api}/quota`, { headers: accessHeaders });
    if (!response.ok) throw new Error("Quota unavailable");
    const { quota } = await response.json();
    updateQuota(quota);
  } catch {
    quotaLabel.textContent = "暂时无法读取今日额度。";
  }
}

function setOutput(text) {
  output.textContent = text;
  output.hidden = false;
  variants.hidden = true;
  variants.replaceChildren();
  copyState.textContent = "";
}

function showVariants(result) {
  const choices = result.variants ?? [{ level: "standard", text: result.text }];
  const cards = choices.map(({ level, text }) => {
    const card = variantTemplate.content.firstElementChild.cloneNode(true);
    const label = variantLabels[level];
    card.classList.toggle("recommended", level === "standard");
    card.querySelector("h3").textContent = level === "standard" ? "标准版（推荐）" : label;
    card.querySelector("p").textContent = text;
    const copy = card.querySelector("button");
    copy.setAttribute("aria-label", `复制${label}`);
    copy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(text);
        copyState.textContent = `已复制${label}`;
      } catch {
        copyState.textContent = "复制失败，可选中指令手动复制。";
      }
    });
    return card;
  });
  output.hidden = true;
  variants.replaceChildren(...cards);
  variants.hidden = false;
  copyState.textContent = `已生成 ${cards.length} 个版本。`;
}

function resetTask() {
  conversation = [];
  clarify.hidden = true;
  answer.required = false;
  answer.value = "";
  showError();
  setOutput("生成的英文指令会显示在这里。");
  updateControls();
}

function validateImage(file) {
  if (file && (!["image/jpeg", "image/png"].includes(file.type) || file.size > 2 * 1024 * 1024)) {
    return "请选择一张不超过 2 MB 的 JPEG 或 PNG 图片。";
  }
  return "";
}

function updateImage(useExample = false) {
  if (imageUrl) URL.revokeObjectURL(imageUrl);
  imageUrl = undefined;
  exampleSelected = useExample;
  const file = image.files[0];
  const problem = validateImage(file);
  resetTask();
  if (problem) {
    image.value = "";
    showError(problem);
  }
  preview.hidden = !useExample && !image.files.length;
  preview.classList.toggle("example-preview", useExample);
  exampleHint.hidden = !useExample;
  if (useExample) {
    thumbnail.alt = "桌面上有三个瓶子和一个空灰托盘。白碟旁是黄盖、绿条纹标签的绿色瓶子。";
    thumbnail.src = exampleScene;
  } else if (preview.hidden) {
    thumbnail.removeAttribute("src");
  } else {
    thumbnail.alt = "已选场景图片";
    imageUrl = URL.createObjectURL(file);
    thumbnail.src = imageUrl;
  }
}

description.addEventListener("input", resetTask);
image.addEventListener("change", () => updateImage());
removeImage.addEventListener("click", () => {
  image.value = "";
  updateImage();
  image.focus();
});
sample.addEventListener("click", () => {
  description.value = exampleTask;
  image.value = "";
  updateImage(true);
  description.focus();
});
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (pending || exhausted || !api) return;
  showError();

  const original = description.value.trim();
  const clarification = clarify.hidden ? "" : answer.value.trim();
  if (!original || (!clarify.hidden && !clarification)) {
    showError(!original ? "请填写操作描述。" : "请填写补充信息。");
    (!original ? description : answer).focus();
    return;
  }

  const turns = clarification
    ? [...conversation, `追问：${question.textContent}\n用户补充：${clarification}`]
    : conversation;
  const task = [original, ...turns].join("\n\n");
  if (task.length > 2000) {
    showError("描述和补充合计最多 2000 字符，请缩短或合并到操作描述。");
    return;
  }

  const body = new FormData();
  body.set("description", task);
  const file = image.files[0];
  if (file) body.set("image", file);
  pending = true;
  updateControls();
  setOutput("正在生成英文指令…");

  let focusAnswer = false;
  try {
    if (exampleSelected) {
      const scene = await fetch(exampleScene);
      if (!scene.ok) throw new Error("示例图片加载失败，请稍后再试。");
      body.set("image", await scene.blob(), "vla-bottle-scene.jpg");
    }
    const response = await fetch(`${api}/generate`, { method: "POST", headers: accessHeaders, body });
    const result = await response.json();
    if (result.quota) {
      const quota = result.quota;
      if (quota.remaining === 0 && !quota.blocked) quota.blocked = "browser";
      updateQuota(quota);
      if (!quota.blocked) void readQuota();
    }
    if (!response.ok) throw new Error(result.error || "生成失败，请稍后再试。");

    conversation = turns;
    const needsAnswer = result.status === "clarify";
    clarify.hidden = !needsAnswer;
    answer.required = needsAnswer;
    answer.value = "";
    if (needsAnswer) {
      question.textContent = result.text;
      setOutput("补充任务信息后继续生成。");
      focusAnswer = true;
    } else if (result.status === "ready") {
      showVariants(result);
    } else {
      setOutput(result.text);
    }
  } catch (error) {
    showError(error instanceof TypeError ? "无法连接生成服务，请检查网络后重试。" : error.message);
    setOutput("本次未生成指令。");
  } finally {
    pending = false;
    updateControls();
    if (focusAnswer) answer.focus();
  }
});

updateControls();
void readQuota();
