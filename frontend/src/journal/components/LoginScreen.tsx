import { useState } from 'react';
import { UserPlus, LogIn, Mail, LockKeyhole, ShieldCheck } from 'lucide-react';
import { TrineMark } from '../../components/TrineMark';
import { Input } from './ui/input';
import { Button } from './ui/button';
const errorText = (error: unknown) => error instanceof Error ? error.message : '请求失败，请重试';
export default function LoginScreen({
  busy,
  error,
  registrationEnabled,
  onAuthenticate,
}: {
  busy: boolean;
  error: string;
  registrationEnabled: boolean;
  onAuthenticate: (
    mode: "login" | "register",
    email: string,
    password: string,
  ) => Promise<void>;
}) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [formError, setFormError] = useState("");
  const register = mode === "register";
  const switchMode = (next: "login" | "register") => {
    setMode(next);
    setPassword("");
    setConfirmation("");
    setFormError("");
  };
  return (
    <main className="login-page">
      <section className="login-story" aria-hidden="true">
        <div className="login-brand">
          <span className="login-brand-mark">
            <TrineMark size={20} />
          </span>
          <span>
            Trine
            <small>QUANTITATIVE STUDIO</small>
          </span>
        </div>
        <div className="login-copy">
          <span className="login-kicker">RESEARCH · VERIFY · LEDGER</span>
          <h1>研究策略，也管理资产。</h1>
          <p>行情与策略回测、资产总览与定投计划，在同一个安静克制的工作台里自然衔接。</p>
          <div className="login-preview-card">
            <div className="login-preview-meta">
              <span>STRATEGY EQUITY · BENCHMARK</span>
              <strong>+28.4%</strong>
            </div>
            <svg viewBox="0 0 360 96" fill="none" className="login-preview-curve">
              <defs>
                <linearGradient id="trineLoginFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.22" />
                  <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
                </linearGradient>
              </defs>
              <line x1="0" y1="24" x2="360" y2="24" stroke="var(--border-soft)" strokeDasharray="3 5" />
              <line x1="0" y1="56" x2="360" y2="56" stroke="var(--border-soft)" strokeDasharray="3 5" />
              <path
                d="M0 78 C32 74, 54 66, 86 64 C118 62, 138 71, 170 55 C202 39, 224 44, 256 32 C288 20, 318 24, 360 10 L360 96 L0 96 Z"
                fill="url(#trineLoginFill)"
              />
              <path
                d="M0 78 C32 74, 54 66, 86 64 C118 62, 138 71, 170 55 C202 39, 224 44, 256 32 C288 20, 318 24, 360 10"
                stroke="var(--accent)"
                strokeWidth="2.2"
                strokeLinecap="round"
              />
              <path
                d="M0 82 C44 79, 88 76, 132 74 C180 72, 232 63, 286 58 C318 55, 340 52, 360 47"
                stroke="var(--muted)"
                strokeOpacity="0.4"
                strokeWidth="1.4"
                strokeDasharray="4 4"
                strokeLinecap="round"
              />
              <circle cx="360" cy="10" r="3.5" fill="var(--accent)" />
            </svg>
          </div>
        </div>
        <div className="login-capabilities">
          <span>行情 · 回测 · 组合研究</span>
          <span>账户 · 资产 · 定投手账</span>
        </div>
      </section>
      <section className="login-panel">
        <form
          className="login-card"
          onSubmit={(event) => {
            event.preventDefault();
            setFormError("");
            if (register && password !== confirmation) {
              setFormError("两次输入的密码不一致");
              return;
            }
            void onAuthenticate(mode, email, password).catch((cause) =>
              setFormError(errorText(cause)),
            );
          }}
        >
          <span className="login-mark">
            {register ? <UserPlus size={23} /> : <LogIn size={23} />}
          </span>
          <div>

            <h2>{register ? "创建 Trine 账号" : "欢迎回来"}</h2>
            <p>
              {register
                ? "创建账号，开始策略研究与个人资产记录。"
                : "登录后继续你的策略研究与资产记录。"}
            </p>
          </div>
          <label htmlFor="login-email">
            <span>登录邮箱</span>
            <span className="login-input">
              <Mail size={17} />
              <Input
                id="login-email"
                type="email"
                autoComplete="email"
                placeholder="name@example.com"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                required
              />
            </span>
          </label>
          <label htmlFor="login-password">
            <span>密码</span>
            <span className="login-input">
              <LockKeyhole size={17} />
              <Input
                id="login-password"
                type="password"
                autoComplete={register ? "new-password" : "current-password"}
                minLength={register ? 8 : undefined}
                maxLength={128}
                placeholder={register ? "至少 8 个字符" : "输入密码"}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                required
              />
            </span>
          </label>
          {register && (
            <label htmlFor="register-password-confirmation">
              <span>确认密码</span>
              <span className="login-input">
                <ShieldCheck size={17} />
                <Input
                  id="register-password-confirmation"
                  type="password"
                  autoComplete="new-password"
                  minLength={8}
                  maxLength={128}
                  value={confirmation}
                  onChange={(event) => setConfirmation(event.target.value)}
                  placeholder="再次输入密码"
                  required
                />
              </span>
            </label>
          )}
          {(formError || error) && (
            <p className="login-error" role="alert">{formError || error}</p>
          )}
          <Button type="submit" className="primary-button" disabled={busy}>
            {busy
              ? register
                ? "正在创建…"
                : "正在验证…"
              : register
                ? "注册并进入 Trine"
                : "登录 Trine"}
          </Button>
          {registrationEnabled && (
            <div className="auth-switch">
              <span>{register ? "已经有账号？" : "第一次使用 Trine？"}</span>
              <button
                type="button"
                disabled={busy}
                onClick={() => switchMode(register ? "login" : "register")}
              >
                {register ? "返回登录" : "创建账号"}
              </button>
            </div>
          )}
          <small className="login-security">
            <ShieldCheck size={13} /> 密码安全存储，每个账号的数据相互隔离
          </small>
        </form>
      </section>
    </main>
  );
}
