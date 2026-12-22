import { useState, type FormEvent } from "react";
import { Eye, EyeOff, LockKeyhole, LogIn, UserRound, UserPlus } from "lucide-react";
import { apiFetch } from "./apiClient";

export type PortalUser = {
  id: string;
  login: string;
  displayName: string;
  role: string;
  workspaces: string[];
  yougileTokenConfigured: boolean;
  avatarData?: string | null;
};

type Mode = "login" | "register";

const minPasswordLength = 8;

export default function LoginPage({
  onAuthenticated
}: {
  onAuthenticated: (user: PortalUser) => void;
}) {
  const [mode, setMode] = useState<Mode>("login");
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [registrationKeyVisible, setRegistrationKeyVisible] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [rememberMe, setRememberMe] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const switchMode = () => {
    if (submitting) return;
    setMode((current) => (current === "login" ? "register" : "login"));
    setPasswordVisible(false);
    setRegistrationKeyVisible(false);
    setError("");
    setNotice("");
  };

  const submitLogin = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;

    const form = event.currentTarget;
    const formData = new FormData(form);
    setSubmitting(true);
    setError("");
    setNotice("");

    try {
      // Cookie сессии проставляет apiFetch: credentials: "same-origin" по умолчанию.
      const response = await apiFetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          login: String(formData.get("username") ?? ""),
          password: String(formData.get("password") ?? ""),
          rememberMe
        })
      });
      const data = await response.json() as { user?: PortalUser; error?: string };

      if (!response.ok || !data.user) {
        setError(data.error ?? "Не удалось войти в портал.");
        return;
      }

      // Пароль сразу вычищаем из формы, чтобы он не оставался в DOM.
      form.reset();
      onAuthenticated(data.user);
    } catch {
      setError("Не удалось связаться с сервером. Проверьте, что API запущен.");
    } finally {
      setSubmitting(false);
    }
  };

  const submitRegister = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;

    const form = event.currentTarget;
    const formData = new FormData(form);
    const password = String(formData.get("password") ?? "");
    const passwordRepeat = String(formData.get("passwordRepeat") ?? "");

    if (password.length < minPasswordLength) {
      setError(`Пароль должен быть не короче ${minPasswordLength} символов.`);
      return;
    }
    if (password !== passwordRepeat) {
      setError("Пароли не совпадают.");
      return;
    }

    setSubmitting(true);
    setError("");
    setNotice("");

    try {
      const response = await apiFetch("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          login: String(formData.get("username") ?? ""),
          displayName: String(formData.get("displayName") ?? "").trim() || undefined,
          password,
          registrationKey: String(formData.get("registrationKey") ?? "")
        })
      });
      const data = await response.json() as { user?: PortalUser; error?: string };

      if (!response.ok || !data.user) {
        setError(data.error ?? "Не удалось зарегистрироваться.");
        return;
      }

      // Сессия выдаётся сразу после регистрации, вводить пароль ещё раз не нужно.
      form.reset();
      onAuthenticated(data.user);
    } catch {
      setError("Не удалось связаться с сервером. Проверьте, что API запущен.");
    } finally {
      setSubmitting(false);
    }
  };

  const passwordField = (name: string, autoComplete: string, placeholder: string, enterKeyHint: "next" | "go" = "next") => {
    const isRegistrationKey = name === "registrationKey";
    const visible = isRegistrationKey ? registrationKeyVisible : passwordVisible;
    const setVisible = isRegistrationKey ? setRegistrationKeyVisible : setPasswordVisible;
    const fieldName = isRegistrationKey ? "ключ регистрации" : "пароль";

    return (
      <span className="login-input">
        <LockKeyhole size={16} aria-hidden="true" />
        <input name={name} type={visible ? "text" : "password"} autoComplete={autoComplete} autoCapitalize="none" autoCorrect="off" spellCheck={false} enterKeyHint={enterKeyHint} placeholder={placeholder} required />
        <button
          className="login-password-toggle"
          type="button"
          aria-label={`${visible ? "Скрыть" : "Показать"} ${fieldName}`}
          onClick={() => setVisible((current) => !current)}
        >
          {visible ? <Eye size={17} /> : <EyeOff size={17} />}
        </button>
      </span>
    );
  };

  return (
    <main className="login-page">
      <header className="login-brand">
        <span className="login-brand-icon" aria-hidden="true"><span className="brand-mark"><span /><span /><span /><span /></span></span>
        <strong>DAPS</strong>
      </header>

      <section className="login-form-wrap" aria-labelledby="login-title">
        <div className="login-heading">
          <span className="login-lock-icon" aria-hidden="true">{mode === "login" ? <LogIn size={25} /> : <UserPlus size={25} />}</span>
          <h1 id="login-title">{mode === "login" ? "Вход в портал" : "Регистрация в портале"}</h1>
          <p>{mode === "login"
            ? "Войдите с учётной записью DAPS."
            : "Придумайте логин и пароль, ключ регистрации выдаёт администратор."}</p>
        </div>

        {mode === "login" ? (
          <form className="login-form" onSubmit={submitLogin}>
            <label className="login-field">
              <span className="login-sr-only">Логин</span>
              <span className="login-input">
                <UserRound size={16} aria-hidden="true" />
                <input name="username" type="text" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} enterKeyHint="next" placeholder="Логин" required />
              </span>
            </label>
            <label className="login-field">
              <span className="login-sr-only">Пароль</span>
              {passwordField("password", "current-password", "Пароль", "go")}
            </label>
            <div className="login-form-options">
              <label className="login-remember"><input type="checkbox" checked={rememberMe} onChange={(event) => setRememberMe(event.target.checked)} /> <span>Запомнить меня</span></label>
            </div>
            <button className="login-submit" type="submit" disabled={submitting}>
              {submitting ? "Проверяем…" : "Войти"}
            </button>
            {error && <p className="login-notice login-notice-error" role="alert">{error}</p>}
            {notice && <p className="login-notice" role="status">{notice}</p>}
          </form>
        ) : (
          <form className="login-form" onSubmit={submitRegister}>
            <label className="login-field">
              <span>Логин</span>
              <input name="username" type="text" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} enterKeyHint="next" placeholder="Придумайте логин" minLength={3} required />
            </label>
            <label className="login-field">
              <span>Имя пользователя</span>
              <input name="displayName" type="text" autoComplete="name" autoCapitalize="words" enterKeyHint="next" placeholder="Как вас показывать в портале" />
            </label>
            <label className="login-field">
              <span>Пароль</span>
              {passwordField("password", "new-password", `Не короче ${minPasswordLength} символов`)}
            </label>
            <label className="login-field">
              <span>Повторите пароль</span>
              {passwordField("passwordRepeat", "new-password", "Ещё раз для проверки")}
            </label>
            <label className="login-field">
              <span>Ключ регистрации</span>
              {passwordField("registrationKey", "off", "Ключ от администратора", "go")}
            </label>
            <button className="login-submit" type="submit" disabled={submitting}>
              {submitting ? "Создаём аккаунт…" : "Зарегистрироваться"}
            </button>
            {error && <p className="login-notice login-notice-error" role="alert">{error}</p>}
            {notice && <p className="login-notice" role="status">{notice}</p>}
          </form>
        )}

        <button className="login-mode-switch" type="button" onClick={switchMode} disabled={submitting}>
          {mode === "login" ? <>Нет учётной записи? <strong>Зарегистрироваться</strong></> : <>Уже есть учётная запись? <strong>Войти</strong></>}
        </button>
      </section>
    </main>
  );
}
