"use client";

import { loginScope } from "../styles/scopes";

import { FormEvent, useState } from "react";
import { ArrowRight, LockKeyhole, ShieldCheck } from "lucide-react";
import { Button, Input } from "../components/ui/controls";

export default function LanLoginPage() {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const response = await fetch("/api/lan-auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      const payload = await response.json() as { detail?: string };
      if (!response.ok) throw new Error(payload.detail ?? `HTTP ${response.status}`);
      window.location.replace("/");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法登录");
      setSubmitting(false);
    }
  }

  return (
    <main className={`${loginScope} lan-login-shell`}>
      <section className="lan-login-card" aria-labelledby="lan-login-title">
        <div className="lan-login-brand">
          <img alt="" height="44" src="/assets/trading-partner-brand/logo.png" width="44" />
          <div>
            <strong>Trading Partner</strong>
            <span>受信任的局域网访问</span>
          </div>
        </div>
        <div className="lan-login-lock" aria-hidden="true"><LockKeyhole /></div>
        <p className="eyebrow">本地枢纽</p>
        <h1 id="lan-login-title">解锁此控制台</h1>
        <p className="lan-login-copy">
          输入运行 Trading Partner 的 Mac 上设置的密码。此浏览器的会话有效期为 12 小时。
        </p>
        <form className="lan-login-form" onSubmit={submit}>
          <label htmlFor="lan-password"><b className="required-mark" aria-hidden="true">*</b>LAN 密码</label>
          <Input
            autoComplete="current-password"
            autoFocus
            id="lan-password"
            minLength={16}
            onChange={(event) => setPassword(event.target.value)}
            placeholder="请输入局域网密码"
            required
            type="password"
            value={password}
          />
          {error ? <p className="lan-login-error" role="alert">{error}</p> : null}
          <Button disabled={submitting || password.length < 1} type="submit">
            {submitting ? "解锁中…" : "解锁控制台"}
            <ArrowRight aria-hidden="true" />
          </Button>
        </form>
        <div className="lan-login-note">
          <ShieldCheck aria-hidden="true" />
          <span>数据 API 仍绑定在主机 Mac 上的127.0.0.1地址。</span>
        </div>
      </section>
    </main>
  );
}
