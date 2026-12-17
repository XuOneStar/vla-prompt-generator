const DAY = 86_400_000;
const MINUTE = 60_000;
const BEIJING_OFFSET = 8 * 60 * MINUTE;
const NETWORK_LIMIT = 15;

export class Quota {
  constructor(state, env) {
    this.storage = state.storage;
    this.sql = state.storage.sql;
    this.browserLimit = Number(env.BROWSER_DAILY_LIMIT);
    this.siteLimit = Number(env.SITE_DAILY_LIMIT);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS counts (
      scope TEXT NOT NULL,
      bucket INTEGER NOT NULL,
      subject TEXT NOT NULL,
      used INTEGER NOT NULL,
      PRIMARY KEY (scope, bucket, subject)
    )`);
  }

  async fetch(request) {
    const { browser, network, reserve } = await request.json();
    const now = Date.now();
    const day = Math.floor((now + BEIJING_OFFSET) / DAY);
    const minute = Math.floor(now / MINUTE);
    const resetAt = new Date((day + 1) * DAY - BEIJING_OFFSET).toISOString();
    const result = this.storage.transactionSync(() => {
      const browserUsed = this.used("browser", day, browser);
      const siteUsed = this.used("site", day, "");
      const remaining = Math.max(0, this.browserLimit - browserUsed);
      if (siteUsed >= this.siteLimit) return { remaining, resetAt, blocked: "site" };
      if (!remaining) return { remaining, resetAt, blocked: "browser" };
      if (!reserve) return { remaining, resetAt };
      if (this.used("network", minute, network) >= NETWORK_LIMIT) {
        return { remaining, resetAt, blocked: "network" };
      }

      this.sql.exec("DELETE FROM counts WHERE scope = 'network' AND bucket < ?", minute);
      this.sql.exec("DELETE FROM counts WHERE scope IN ('browser', 'site') AND bucket < ?", day);
      this.increment("browser", day, browser);
      this.increment("site", day, "");
      this.increment("network", minute, network);
      return { remaining: remaining - 1, resetAt };
    });
    return Response.json(result);
  }

  used(scope, bucket, subject) {
    const [row] = this.sql.exec(
      "SELECT used FROM counts WHERE scope = ? AND bucket = ? AND subject = ?",
      scope, bucket, subject,
    );
    return row?.used ?? 0;
  }

  increment(scope, bucket, subject) {
    this.sql.exec(`INSERT INTO counts (scope, bucket, subject, used)
      VALUES (?, ?, ?, 1)
      ON CONFLICT (scope, bucket, subject) DO UPDATE SET used = used + 1`,
    scope, bucket, subject);
  }
}
