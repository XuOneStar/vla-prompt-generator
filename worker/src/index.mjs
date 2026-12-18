import { instructions } from "./prompt.mjs";
import bottleScene from "./private/vla-bottle-scene.jpg";
export { Quota } from "./quota.mjs";

const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const MAX_BODY_BYTES = MAX_IMAGE_BYTES + 32 * 1024;
const MAX_DESCRIPTION = 2000;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const variantLevels = ["concise", "standard", "detailed"];

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function respond(origin, body, status = 200) {
  const headers = {
    "Access-Control-Allow-Origin": origin,
    "Cache-Control": "no-store",
    Vary: "Origin",
  };
  return Response.json(body, { status, headers });
}

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (path === "/examples/bottle-scene.jpg") {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
      }
      return new Response(request.method === "HEAD" ? null : bottleScene, {
        headers: {
          "Content-Type": "image/jpeg",
          "Content-Length": String(bottleScene.byteLength),
          "Cache-Control": "public, max-age=300",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }
    const origin = request.headers.get("Origin");
    if (!origin || origin !== env.ALLOWED_ORIGIN) {
      return new Response("Forbidden", { status: 403 });
    }

    if (path !== "/generate" && path !== "/quota") {
      return respond(origin, { error: "接口不存在。" }, 404);
    }
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": origin,
          "Access-Control-Allow-Methods": "GET, POST",
          "Access-Control-Allow-Headers": "Content-Type, X-VLA-Browser",
          "Access-Control-Max-Age": "600",
          Vary: "Origin",
        },
      });
    }
    const reserve = path === "/generate";
    if (request.method !== (reserve ? "POST" : "GET")) {
      return respond(origin, { error: "请求方法不正确。" }, 405);
    }

    let quota;
    try {
      const browser = request.headers.get("X-VLA-Browser");
      if (!browser || !UUID.test(browser)) throw new RequestError(400, "浏览器标识无效，请刷新页面。");

      // Validate everything possible before reserving the upstream call.
      const endpoint = reserve ? gatewayEndpoint(env) : null;
      const content = reserve ? await readContent(request) : null;
      const network = reserve ? await networkKey(request, env) : "";
      quota = await checkQuota(env, browser.toLowerCase(), network, reserve);

      if (!reserve) return respond(origin, { quota });
      if (quota.blocked) {
        return respond(origin, { error: quotaMessage(quota.blocked), quota }, 429);
      }
      const result = await generate(endpoint, env.VOLC_GATEWAY_API_KEY, content);
      return respond(origin, { ...result, quota });
    } catch (error) {
      const status = error instanceof RequestError ? error.status : 500;
      const message = error instanceof RequestError ? error.message : "服务暂时不可用，请稍后再试。";
      return respond(origin, { error: message, quota }, status);
    }
  },
};

function gatewayEndpoint(env) {
  try {
    const url = new URL(env.VOLC_GATEWAY_BASE_URL);
    if (
      url.protocol === "https:" &&
      url.pathname.replace(/\/+$/, "").endsWith("/v1") &&
      !url.username && !url.password && !url.search && !url.hash &&
      env.VOLC_GATEWAY_API_KEY?.trim() && env.QUOTA_IP_SECRET
    ) {
      url.pathname = url.pathname.replace(/\/+$/, "") + "/chat/completions";
      return url;
    }
  } catch {
    // An unset or invalid URL is a server configuration error.
  }
  throw new RequestError(503, "网关尚未配置，请联系站点维护者。");
}

async function readContent(request) {
  const type = request.headers.get("Content-Type") ?? "";
  if (!type.toLowerCase().startsWith("multipart/form-data;") || !request.body) {
    throw new RequestError(415, "请通过网页提交文字和可选图片。");
  }
  if (Number(request.headers.get("Content-Length")) > MAX_BODY_BYTES) {
    throw new RequestError(413, "请求过大，图片最大为 2 MB。");
  }

  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      throw new RequestError(413, "请求过大，图片最大为 2 MB。");
    }
    chunks.push(value);
  }

  let form;
  try {
    form = await new Response(new Blob(chunks), { headers: { "Content-Type": type } }).formData();
  } catch {
    throw new RequestError(400, "无法读取上传内容。");
  }
  const description = form.get("description");
  if (typeof description !== "string" || !description.trim() || description.length > MAX_DESCRIPTION) {
    throw new RequestError(400, "请输入 1–2000 字符的任务描述。");
  }
  const text = description.trim();
  const example = form.get("example");
  const image = form.get("image");
  if (example !== null) {
    if (example !== "bottle-scene" || image !== null) {
      throw new RequestError(400, "请选择一个有效的云端示例或一张自己的图片。");
    }
    return imageContent(text, new Uint8Array(bottleScene), "image/jpeg");
  }
  if (image === null) return text;
  if (!(image instanceof File) || image.size > MAX_IMAGE_BYTES || !image.size) {
    throw new RequestError(400, "请选择一张不超过 2 MB 的 JPEG 或 PNG 图片。");
  }

  const bytes = new Uint8Array(await image.arrayBuffer());
  const pngHeader = [137, 80, 78, 71, 13, 10, 26, 10];
  const mime = pngHeader.every((byte, index) => byte === bytes[index]) ? "image/png"
    : bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 ? "image/jpeg" : null;
  if (!mime) throw new RequestError(400, "图片内容必须是 JPEG 或 PNG。");

  return imageContent(text, bytes, mime);
}

function imageContent(text, bytes, mime) {
  return [
    { type: "text", text },
    { type: "image_url", image_url: { url: `data:${mime};base64,${bytes.toBase64()}` } },
  ];
}

async function networkKey(request, env) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw", encoder.encode(env.QUOTA_IP_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const address = request.headers.get("CF-Connecting-IP") ?? "local";
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(address));
  return new Uint8Array(signature).toBase64();
}

async function checkQuota(env, browser, network, reserve) {
  const limits = [env.BROWSER_DAILY_LIMIT, env.SITE_DAILY_LIMIT].map(Number);
  if (limits.some((limit) => !Number.isSafeInteger(limit) || limit < 1)) {
    throw new RequestError(503, "站点额度尚未配置，请联系站点维护者。");
  }
  const counter = env.QUOTA.get(env.QUOTA.idFromName("public-vla-quota"));
  const result = await counter.fetch("https://quota.internal/", {
    method: "POST",
    body: JSON.stringify({ browser, network, reserve }),
  });
  if (!result.ok) throw new RequestError(503, "额度服务暂时不可用，请稍后再试。");
  return result.json();
}

function quotaMessage(blocked) {
  if (blocked === "site") return "全站今日额度已用完，北京时间 00:00 重置。";
  if (blocked === "browser") return "此浏览器今日额度已用完，北京时间 00:00 重置。";
  return "当前网络提交过于频繁，请稍后再试。";
}

async function generate(endpoint, apiKey, content) {
  const hasImage = typeof content !== "string";
  let response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      redirect: "manual",
      signal: AbortSignal.timeout(60_000),
      body: JSON.stringify({
        model: hasImage ? "doubao-seed-2.1-pro" : "deepseek-v4-flash",
        messages: [
          { role: "system", content: instructions },
          { role: "user", content },
        ],
        reasoning_effort: hasImage ? "low" : "none",
        response_format: { type: "json_object" },
        max_completion_tokens: 3072,
      }),
    });
  } catch (error) {
    if (error.name === "TimeoutError") throw new RequestError(504, "网关响应超时，请稍后再试。");
    throw new RequestError(502, "无法连接火山网关，请稍后再试。");
  }

  if (response.status === 429) throw new RequestError(503, "火山网关暂时限流，请稍后再试。");
  if (!response.ok) throw new RequestError(502, `火山网关返回 HTTP ${response.status}。`);

  let finishReason;
  try {
    const data = await response.json();
    const choice = data.choices[0];
    finishReason = choice.finish_reason;
    const content = choice.message.content.trim();
    const result = JSON.parse(content.replace(/^```(?:json)?\s*([\s\S]+?)\s*```$/i, "$1"));
    return validateOutput(result);
  } catch {
    if (finishReason === "length") {
      throw new RequestError(502, "模型输出达到长度上限，请缩短操作描述后再试。");
    }
    throw new RequestError(502, "模型没有返回有效的提示词或追问，请稍后再试。");
  }
}

function validateOutput(result) {
  if (!result || typeof result !== "object") throw new Error("Invalid output");
  if (result.status === "ready") {
    if (!Array.isArray(result.variants)) throw new Error("Missing variants");
    const byLevel = new Map();
    for (const variant of result.variants) {
      if (!variantLevels.includes(variant?.level) || typeof variant.text !== "string") continue;
      const text = variant.text.trim();
      if (text && !byLevel.has(variant.level)) byLevel.set(variant.level, text);
    }
    const standard = byLevel.get("standard");
    if (!standard) throw new Error("Missing standard prompt");

    const concise = byLevel.get("concise");
    if (concise && concise.split(/\s+/).length >= standard.split(/\s+/).length) {
      byLevel.delete("concise");
    }
    const seen = new Set([normalizePrompt(standard)]);
    for (const level of ["concise", "detailed"]) {
      const text = byLevel.get(level);
      if (!text) continue;
      const key = normalizePrompt(text);
      if (seen.has(key)) byLevel.delete(level);
      seen.add(key);
    }
    const variants = variantLevels.filter((level) => byLevel.has(level))
      .map((level) => ({ level, text: byLevel.get(level) }));
    // Keep the standard prompt available to pages still using the previous response format.
    return { status: "ready", text: standard, variants };
  }
  if ((result.status === "clarify" || result.status === "unsupported") &&
      typeof result.text === "string" && result.text.trim()) {
    return { status: result.status, text: result.text.trim() };
  }
  throw new Error("Invalid output");
}

function normalizePrompt(text) {
  return text.toLowerCase().replace(/\s+/g, " ").replace(/[.!?]+$/, "");
}
