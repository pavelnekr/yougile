import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Ban,
  CheckCircle2,
  ChevronRight,
  LayoutDashboard,
  LockKeyhole,
  KeyRound,
  LoaderCircle,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  UserPlus,
  UsersRound,
  X
} from "lucide-react";
import { apiFetch } from "./apiClient";
import Modal from "./Modal";
import ConfirmDialog from "./ConfirmDialog";
import type { PortalUser } from "./LoginPage";
import { PORTAL_VERSION } from "./version";

type AdminUser = {
  id: string;
  login: string;
  displayName: string;
  role: string;
  workspaces: string[];
  managerId: string | null;
  active: boolean;
  yougileTokenConfigured: boolean;
  createdAt: string;
  activeSessions: number;
  lastSeenAt: string | null;
  stats: { lastOperationAt: string | null };
};

// Подписи ролей для выпадающих списков. Значения совпадают с enum PortalRole.
const roles = [
  { value: "ADMIN", label: "Администратор" },
  { value: "OPERATOR", label: "Оператор" },
  { value: "MANAGER", label: "Руководитель" },
  { value: "VIEWER", label: "Наблюдатель" }
] as const;

const workspaces = [
  { value: "WORK_MANAGEMENT", label: "Управление работами" },
  { value: "COORDINATION", label: "Согласование/Оповещение" },
  { value: "WORK_PLANNING", label: "Планирование работ" },
  { value: "DAPS", label: "DAPS" },
  { value: "LTP", label: "1ЛТП" },
  { value: "LTP2", label: "Календарь" }
] as const;

const minPasswordLength = 8;

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "Не удалось выполнить запрос.";
}

// Текст подтверждения изменения. Формулировки без родовых окончаний:
// в портале работают и мужчины, и женщины.
type AccountChanges = { role?: string; active?: boolean; workspaces?: string[]; managerId?: string | null };

function describePatch(user: AdminUser, changes: AccountChanges, revokedSessions: number) {
  if (changes.active === false) {
    return `${user.displayName}: доступ закрыт, сессий завершено — ${formatNumber(revokedSessions)}.`;
  }
  if (changes.active === true) {
    return `${user.displayName}: доступ восстановлен.`;
  }
  if (changes.role) {
    return `${user.displayName}: роль изменена на «${roles.find((item) => item.value === changes.role)?.label ?? changes.role}».`;
  }
  if (changes.workspaces) return `${user.displayName}: доступ к разделам обновлён.`;
  if (changes.managerId !== undefined) return `${user.displayName}: руководитель обновлён.`;
  return `${user.displayName}: изменения сохранены.`;
}

function formatNumber(value: number) {
  return value.toLocaleString("ru-RU");
}

function formatDateTime(value: string | null) {
  if (!value) return "—";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "—";
  return date.toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "short" });
}

function getInitials(displayName: string) {
  return displayName.trim().split(/\s+/).slice(0, 2).map((word) => word.slice(0, 1)).join("").toLocaleUpperCase("ru");
}

// Пароль генерируется на клиенте: он никуда не уходит, пока администратор
// не подтвердит смену. Алфавит без похожих символов (0/O, 1/l).
function generatePassword() {
  const alphabet = "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const values = crypto.getRandomValues(new Uint32Array(14));
  return Array.from(values, (value) => alphabet[value % alphabet.length]).join("");
}

function PasswordDialog({
  user,
  onClose,
  onSubmit
}: {
  user: AdminUser;
  onClose: () => void;
  onSubmit: (password: string) => Promise<void>;
}) {
  const [password, setPassword] = useState(() => generatePassword());
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const submit = async () => {
    if (saving) return;
    if (password.length < minPasswordLength) {
      setError(`Пароль должен быть не короче ${minPasswordLength} символов.`);
      return;
    }
    setSaving(true);
    setError("");
    try {
      await onSubmit(password);
    } catch (reason) {
      setError(errorMessage(reason));
      setSaving(false);
    }
  };

  return (
    <Modal labelledBy="admin-password-title" className="admin-account-dialog" onDismiss={() => { if (!saving) onClose(); }}>
      <div className="modal-heading">
        <span className="modal-icon"><KeyRound size={17} /></span>
        <div>
          <h2 id="admin-password-title">Новый пароль</h2>
          <p>{user.displayName} · {user.login}</p>
        </div>
      </div>
      <div className="modal-body">
        <label className="modal-field">
          <span>Пароль</span>
          <span className="modal-field-row">
            <input value={password} onChange={(event) => { setPassword(event.target.value); setError(""); }} autoFocus />
            <button type="button" className="text-button" onClick={() => setPassword(generatePassword())}>Сгенерировать</button>
          </span>
        </label>
        <p className="modal-note">
          Передайте пароль сотруднику любым защищённым каналом. Все активные сессии будут завершены,
          чтобы старый пароль не продолжал работать.
        </p>
        {error && <p className="modal-error" role="alert">{error}</p>}
      </div>
      <div className="modal-actions">
        <button type="button" className="text-button" onClick={onClose} disabled={saving}>Отмена</button>
        <button type="button" className="btn-primary" onClick={() => void submit()} disabled={saving}>
          {saving ? "Сохраняем…" : "Сменить пароль"}
        </button>
      </div>
    </Modal>
  );
}

function YougileTokenDialog({
  user,
  configured,
  onClose,
  onSubmit,
  onRemove
}: {
  user: AdminUser;
  configured: boolean;
  onClose: () => void;
  onSubmit: (token: string) => Promise<void>;
  onRemove: () => Promise<void>;
}) {
  const [token, setToken] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const submit = async () => {
    if (saving) return;
    if (!token.trim()) {
      setError("Введите токен YouGile.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      await onSubmit(token.trim());
    } catch (reason) {
      setError(errorMessage(reason));
      setSaving(false);
    }
  };

  const remove = async () => {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      await onRemove();
    } catch (reason) {
      setError(errorMessage(reason));
      setSaving(false);
    }
  };

  return (
    <Modal labelledBy="admin-yougile-token-title" className="admin-account-dialog" onDismiss={() => { if (!saving) onClose(); }}>
      <div className="modal-heading">
        <span className="modal-icon"><KeyRound size={17} /></span>
        <div>
          <h2 id="admin-yougile-token-title">Токен YouGile</h2>
          <p>{user.displayName} · {user.login}</p>
        </div>
      </div>
      <div className="modal-body">
        <label className="modal-field">
          <span>Персональный токен сотрудника</span>
          <input
            type="password"
            autoComplete="new-password"
            value={token}
            onChange={(event) => { setToken(event.target.value); setError(""); }}
            placeholder="Вставьте токен YouGile"
            autoFocus
          />
        </label>
        <p className="modal-note">
          {configured
            ? "Токен уже настроен, но его значение не отображается. Новый токен будет проверен и заменит текущий."
            : "Токен будет проверен в YouGile и сохранён в базе портала в зашифрованном виде."}
        </p>
        {error && <p className="modal-error" role="alert">{error}</p>}
      </div>
      <div className="modal-actions">
        {configured && (
          <button type="button" className="outline-button admin-profile-danger" onClick={() => void remove()} disabled={saving}>
            <Trash2 size={15} /> Удалить токен
          </button>
        )}
        <button type="button" className="text-button" onClick={onClose} disabled={saving}>Отмена</button>
        <button type="button" className="btn-primary" onClick={() => void submit()} disabled={saving || !token.trim()}>
          {saving ? "Проверяем…" : "Сохранить"}
        </button>
      </div>
    </Modal>
  );
}

function CreateUserDialog({
  onClose,
  onSubmit
}: {
  onClose: () => void;
  onSubmit: (input: { login: string; displayName: string; password: string; role: string }) => Promise<void>;
}) {
  const [login, setLogin] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState(() => generatePassword());
  const [role, setRole] = useState("OPERATOR");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const submit = async () => {
    if (saving) return;
    if (login.trim().length < 3) {
      setError("Логин должен быть не короче 3 символов.");
      return;
    }
    if (password.length < minPasswordLength) {
      setError(`Пароль должен быть не короче ${minPasswordLength} символов.`);
      return;
    }
    setSaving(true);
    setError("");
    try {
      await onSubmit({ login: login.trim(), displayName: displayName.trim(), password, role });
    } catch (reason) {
      setError(errorMessage(reason));
      setSaving(false);
    }
  };

  return (
    <Modal labelledBy="admin-create-title" className="admin-account-dialog" onDismiss={() => { if (!saving) onClose(); }}>
      <div className="modal-heading">
        <span className="modal-icon"><UserPlus size={17} /></span>
        <div>
          <h2 id="admin-create-title">Новая учётная запись</h2>
          <p>Сотрудник сможет войти сразу, ключ регистрации не нужен</p>
        </div>
      </div>
      <div className="modal-body">
        <label className="modal-field">
          <span>Логин</span>
          <input value={login} onChange={(event) => { setLogin(event.target.value); setError(""); }} placeholder="Например: ivanov" autoFocus />
        </label>
        <label className="modal-field">
          <span>Имя пользователя</span>
          <input value={displayName} onChange={(event) => setDisplayName(event.target.value)} placeholder="Иван Иванов" />
        </label>
        <label className="modal-field">
          <span>Роль</span>
          <select value={role} onChange={(event) => setRole(event.target.value)}>
            {roles.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
          </select>
        </label>
        <label className="modal-field">
          <span>Пароль</span>
          <span className="modal-field-row">
            <input value={password} onChange={(event) => { setPassword(event.target.value); setError(""); }} />
            <button type="button" className="text-button" onClick={() => setPassword(generatePassword())}>Сгенерировать</button>
          </span>
        </label>
        {error && <p className="modal-error" role="alert">{error}</p>}
      </div>
      <div className="modal-actions">
        <button type="button" className="text-button" onClick={onClose} disabled={saving}>Отмена</button>
        <button type="button" className="btn-primary" onClick={() => void submit()} disabled={saving}>
          {saving ? "Создаём…" : "Создать запись"}
        </button>
      </div>
    </Modal>
  );
}

export default function AdminUsersPage({
  currentUser,
  onCurrentUserTokenChanged
}: {
  currentUser: PortalUser;
  onCurrentUserTokenChanged: (configured: boolean) => void;
}) {
  const [items, setItems] = useState<AdminUser[]>([]);
  const [search, setSearch] = useState("");
  const [accessFilter, setAccessFilter] = useState("all");
  const [profileView, setProfileView] = useState("overview");
  const [blockTarget, setBlockTarget] = useState<AdminUser | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const detailsRef = useRef<HTMLElement>(null);
  const [loading, setLoading] = useState(true);
  const [pendingId, setPendingId] = useState("");
  const [passwordTarget, setPasswordTarget] = useState<AdminUser | null>(null);
  const [yougileTokenTarget, setYougileTokenTarget] = useState<AdminUser | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AdminUser | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async (signal?: AbortSignal) => {
    const response = await apiFetch("/api/admin/users?days=all", signal ? { signal } : undefined);
    const data = await response.json() as { items?: AdminUser[]; error?: string };
    if (!response.ok || !data.items) {
      throw new Error(data.error ?? "Не удалось загрузить учётные записи.");
    }
    setItems(data.items);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    load(controller.signal)
      .catch((reason) => {
        if (!controller.signal.aborted) setError(errorMessage(reason));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [load]);

  const refresh = async () => {
    setLoading(true);
    try {
      await load();
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setLoading(false);
    }
  };

  const patchUser = async (user: AdminUser, changes: AccountChanges) => {
    if (pendingId) return;
    setPendingId(user.id);
    setError("");
    setNotice("");
    try {
      const response = await apiFetch(`/api/admin/users/${encodeURIComponent(user.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(changes)
      });
      const data = await response.json() as { error?: string; revokedSessions?: number };
      if (!response.ok) throw new Error(data.error ?? "Не удалось изменить учётную запись.");

      setNotice(describePatch(user, changes, data.revokedSessions ?? 0));
      await refresh();
    } catch (reason) {
      setError(errorMessage(reason));
      await refresh();
    } finally {
      setPendingId("");
    }
  };

  const submitPassword = async (user: AdminUser, password: string) => {
    const response = await apiFetch(`/api/admin/users/${encodeURIComponent(user.id)}/password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password })
    });
    const data = await response.json() as { error?: string; revokedSessions?: number };
    if (!response.ok) throw new Error(data.error ?? "Не удалось сменить пароль.");

    setNotice(`Пароль ${user.displayName} изменён, завершено сессий: ${formatNumber(data.revokedSessions ?? 0)}.`);
    setPasswordTarget(null);
    await refresh();
  };

  const submitCreate = async (input: { login: string; displayName: string; password: string; role: string }) => {
    const response = await apiFetch("/api/admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...input, displayName: input.displayName || undefined })
    });
    const data = await response.json() as { error?: string; user?: { login: string } };
    if (!response.ok) throw new Error(data.error ?? "Не удалось создать учётную запись.");

    setNotice(`Учётная запись ${data.user?.login} создана.`);
    setCreateOpen(false);
    await refresh();
  };

  const submitYougileToken = async (user: AdminUser, token: string) => {
    const response = await apiFetch(`/api/admin/users/${encodeURIComponent(user.id)}/yougile-token`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token })
    });
    const data = await response.json() as { error?: string };
    if (!response.ok) throw new Error(data.error ?? "Не удалось сохранить токен YouGile.");

    setNotice(`Токен YouGile для ${user.displayName} проверен и сохранён.`);
    if (user.id === currentUser.id) onCurrentUserTokenChanged(true);
    setYougileTokenTarget(null);
    await refresh();
  };

  const removeYougileToken = async (user: AdminUser) => {
    const response = await apiFetch(`/api/admin/users/${encodeURIComponent(user.id)}/yougile-token`, {
      method: "DELETE"
    });
    const data = await response.json() as { error?: string };
    if (!response.ok) throw new Error(data.error ?? "Не удалось удалить токен YouGile.");

    setNotice(`Токен YouGile для ${user.displayName} удалён.`);
    if (user.id === currentUser.id) onCurrentUserTokenChanged(false);
    setYougileTokenTarget(null);
    await refresh();
  };

  const deleteUser = async (user: AdminUser) => {
    if (pendingId) return;
    setPendingId(user.id);
    setError("");
    setNotice("");
    try {
      const response = await apiFetch(`/api/admin/users/${encodeURIComponent(user.id)}`, { method: "DELETE" });
      const data = await response.json() as { error?: string };
      if (!response.ok) throw new Error(data.error ?? "Не удалось удалить учётную запись.");
      setDeleteTarget(null);
      setNotice(`Учётная запись ${user.login} удалена.`);
      await refresh();
    } catch (reason) {
      setError(errorMessage(reason));
      await refresh();
    } finally {
      setPendingId("");
    }
  };

  const query = search.trim().toLocaleLowerCase("ru");
  const visibleUsers = items.filter((user) => {
    const matchesAccess = accessFilter === "all" || user.active === (accessFilter === "active");
    return matchesAccess && [user.displayName, user.login].some((value) => value.toLocaleLowerCase("ru").includes(query));
  });
  const selectedUser = visibleUsers.find((user) => user.id === selectedId) ?? visibleUsers[0];
  const isSelf = selectedUser?.id === currentUser.id;
  const busy = Boolean(pendingId) || loading;

  return (
    <section className="section-view admin-page">
      <header className="admin-page-header">
        <div className="admin-page-title">
          <span className="admin-page-mark" aria-hidden="true"><UsersRound size={23} /></span>
          <div>
            <h1>Учётные записи</h1>
            <p>Роли, доступ и активность сотрудников</p>
          </div>
        </div>
        <div className="admin-header-actions">
          <button type="button" className="outline-button" disabled={busy} onClick={() => { setError(""); void refresh(); }}>
            <RefreshCw size={16} className={loading ? "template-spinner" : undefined} /> Обновить
          </button>
          <button type="button" className="btn-primary" onClick={() => setCreateOpen(true)}><UserPlus size={16} /> Создать запись</button>
        </div>
      </header>

      {error && <div className="admin-feedback admin-feedback-error" role="alert"><AlertCircle size={17} />{error}</div>}
      {notice && <div className="admin-feedback admin-feedback-success" role="status"><CheckCircle2 size={17} />{notice}</div>}

      <div className="admin-directory">
        <section className="admin-directory-list" aria-labelledby="admin-employee-title" aria-busy={loading}>
          <div className="admin-list-header">
            <div className="admin-list-title">
              <h2 id="admin-employee-title">Сотрудники</h2>
              <span aria-label={`Показано ${visibleUsers.length} из ${items.length}`}>
                {visibleUsers.length === items.length ? formatNumber(items.length) : `${formatNumber(visibleUsers.length)} из ${formatNumber(items.length)}`}
              </span>
            </div>
            <div className="admin-search">
              <Search size={17} aria-hidden="true" />
              <input
                type="search"
                aria-label="Поиск сотрудников"
                placeholder="Имя, логин"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
              {search && (
                <button type="button" aria-label="Очистить поиск" onClick={(event) => {
                  event.currentTarget.parentElement?.querySelector("input")?.focus();
                  setSearch("");
                }}><X size={16} /></button>
              )}
            </div>
            <select className="admin-directory-select" aria-label="Фильтр по статусу" value={accessFilter} onChange={(event) => setAccessFilter(event.target.value)}>
              <option value="all">Все статусы</option>
              <option value="active">Активные</option>
              <option value="blocked">Заблокированные</option>
            </select>
          </div>

          {loading && !items.length ? (
            <div className="admin-directory-empty"><LoaderCircle size={17} className="template-spinner" /> Загружаем сотрудников…</div>
          ) : visibleUsers.length ? (
            <ul className="admin-employee-list">
              {visibleUsers.map((user) => (
                <li key={user.id}>
                  <button
                    type="button"
                    className="admin-employee-row"
                    aria-current={user.id === selectedUser?.id ? "true" : undefined}
                    aria-controls="admin-employee-details"
                    onClick={() => {
                      setProfileView("overview");
                      setSelectedId(user.id);
                      if (window.matchMedia("(max-width: 1000px)").matches) {
                        detailsRef.current?.focus();
                      }
                    }}
                  >
                    <span className="admin-employee-avatar" aria-hidden="true">{getInitials(user.displayName || user.login)}</span>
                    <span className="admin-employee-label">
                      <strong>{user.displayName}</strong>
                      <small>{user.login}{user.id === currentUser.id ? " · это вы" : ""}</small>
                      <span>{roles.find((role) => role.value === user.role)?.label ?? user.role}</span>
                    </span>
                    <span className={`admin-account-status ${user.active ? "is-active" : "is-blocked"}`}>
                      {user.active ? "Активен" : "Заблокирован"}
                    </span>
                    <ChevronRight className="admin-row-chevron" size={16} aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <div className="admin-directory-empty">{items.length ? "По этому запросу ничего не найдено." : "Нет загруженных учётных записей."}</div>
          )}
        </section>

        <section
          id="admin-employee-details"
          className="admin-employee-details"
          aria-label="Настройки выбранной учётной записи"
          tabIndex={-1}
          ref={detailsRef}
        >
          {selectedUser ? (
            <>
              <header className="admin-profile-header">
                <span className="admin-employee-avatar" aria-hidden="true">{getInitials(selectedUser.displayName || selectedUser.login)}</span>
                <div className="admin-profile-name">
                  <h2>{selectedUser.displayName}</h2>
                  <p className="admin-profile-meta"><span>{roles.find((role) => role.value === selectedUser.role)?.label ?? selectedUser.role}{isSelf ? " · это вы" : ""}</span><span>{selectedUser.login}</span></p>
                </div>
                <span className={`admin-account-status ${selectedUser.active ? "is-active" : "is-blocked"}`}>
                  {selectedUser.active ? "Активен" : "Заблокирован"}
                </span>
              </header>

              <div className="admin-profile-nav" role="group" aria-label="Разделы карточки сотрудника">
                {[
                  { id: "overview", label: "Обзор", icon: LayoutDashboard },
                  { id: "access", label: "Доступ", icon: ShieldCheck },
                  { id: "security", label: "Безопасность", icon: LockKeyhole }
                ].map(({ id, label, icon: Icon }) => (
                  <button key={id} type="button" aria-pressed={profileView === id} onClick={() => setProfileView(id)}>
                    <Icon size={16} aria-hidden="true" /> {label}
                  </button>
                ))}
              </div>

              <div className="admin-profile-content" hidden={profileView !== "overview"}>
                <section className="admin-profile-section">
                  <h3>Активность</h3>
                  <dl className="admin-profile-activity">
                    <div><dt>Последний вход</dt><dd>{formatDateTime(selectedUser.lastSeenAt)}</dd></div>
                    <div><dt>Последняя операция</dt><dd>{formatDateTime(selectedUser.stats.lastOperationAt)}</dd></div>
                    <div><dt>Активные сессии</dt><dd>{formatNumber(selectedUser.activeSessions)}</dd></div>
                    <div><dt>Учётная запись создана</dt><dd>{formatDateTime(selectedUser.createdAt)}</dd></div>
                  </dl>
                </section>

                <section className="admin-profile-section">
                  <h3>Команда</h3>
                  <div className="admin-profile-action">
                    <span>Руководитель</span>
                    {items.filter((user) => user.id === selectedUser.managerId).map((user) => (
                      <button key={user.id} className="text-button" type="button" onClick={() => setSelectedId(user.id)}>
                        {user.displayName} <ChevronRight size={15} />
                      </button>
                    ))}
                    {!items.some((user) => user.id === selectedUser.managerId) && <span>Не указан</span>}
                  </div>
                  <details className="admin-report-list" key={selectedUser.id}>
                    <summary>Прямые подчинённые ({items.filter((user) => user.managerId === selectedUser.id).length})</summary>
                    {items.filter((user) => user.managerId === selectedUser.id).map((user) => (
                      <button key={user.id} className="text-button" type="button" onClick={() => setSelectedId(user.id)}>
                        {user.displayName} <ChevronRight size={15} />
                      </button>
                    ))}
                    {!items.some((user) => user.managerId === selectedUser.id) && <p>Нет прямых подчинённых.</p>}
                  </details>
                </section>
              </div>

              <div className="admin-profile-content" hidden={profileView !== "access"}>
                <section className="admin-profile-section">
                  <h3>Роль и доступ</h3>
                  <div className="admin-profile-fields">
                    <label>
                      <span>Роль</span>
                      <select
                        className="admin-directory-select"
                        value={selectedUser.role}
                        disabled={isSelf || busy}
                        title={isSelf ? "Свою роль сменить нельзя" : undefined}
                        onChange={(event) => void patchUser(selectedUser, { role: event.target.value })}
                      >
                        {roles.map((role) => <option key={role.value} value={role.value}>{role.label}</option>)}
                      </select>
                    </label>
                    <label>
                      <span>Руководитель</span>
                      <select
                        className="admin-directory-select"
                        value={selectedUser.managerId ?? ""}
                        disabled={busy}
                        onChange={(event) => void patchUser(selectedUser, { managerId: event.target.value || null })}
                      >
                        <option value="">Без руководителя</option>
                        {items.filter((candidate) => candidate.id !== selectedUser.id && (candidate.active || candidate.id === selectedUser.managerId)).map((candidate) => (
                          <option key={candidate.id} value={candidate.id} disabled={!candidate.active}>
                            {candidate.displayName} · {candidate.login}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  {selectedUser.role !== "ADMIN" && (
                    <div className="admin-workspace-tools">
                      <span>Выбрано {workspaces.filter(({ value }) => selectedUser.workspaces.includes(value)).length} из {workspaces.length}</span>
                      <button type="button" className="text-button" disabled={busy || workspaces.every(({ value }) => selectedUser.workspaces.includes(value))} onClick={() => void patchUser(selectedUser, { workspaces: workspaces.map(({ value }) => value) })}>Выбрать все</button>
                      <button type="button" className="text-button" disabled={busy || !selectedUser.workspaces.length} onClick={() => void patchUser(selectedUser, { workspaces: [] })}>Снять выбор</button>
                    </div>
                  )}
                  <fieldset className="admin-profile-workspaces" disabled={busy}>
                    <legend>Рабочие пространства</legend>
                    {selectedUser.role === "ADMIN" ? (
                      <p><ShieldCheck size={16} /> Доступ ко всем разделам</p>
                    ) : workspaces.map((workspace) => (
                      <label key={workspace.value}>
                        <input
                          type="checkbox"
                          checked={selectedUser.workspaces.includes(workspace.value)}
                          onChange={(event) => {
                            const next = event.target.checked
                              ? [...selectedUser.workspaces, workspace.value]
                              : selectedUser.workspaces.filter((value) => value !== workspace.value);
                            void patchUser(selectedUser, { workspaces: next });
                          }}
                        />
                        {workspace.label}
                      </label>
                    ))}
                  </fieldset>
                </section>

              </div>
              <div className="admin-profile-content" hidden={profileView !== "security"}>
                <section className="admin-profile-section">
                  <h3>Пароль и YouGile</h3>
                  <div className="admin-profile-action">
                    <span>Пароль учётной записи</span>
                    <button type="button" className="outline-button" disabled={busy} onClick={() => setPasswordTarget(selectedUser)}>
                      <KeyRound size={15} /> Сменить пароль
                    </button>
                  </div>
                  <div className="admin-profile-action">
                    <div><span>Токен YouGile</span><small>{selectedUser.yougileTokenConfigured ? "Токен настроен" : "Токен не настроен"}</small></div>
                    <button type="button" className="outline-button" disabled={busy} onClick={() => setYougileTokenTarget(selectedUser)}>
                      <KeyRound size={15} /> {selectedUser.yougileTokenConfigured ? "Заменить токен" : "Подключить"}
                    </button>
                  </div>
                </section>

                {!isSelf && (
                  <section className="admin-profile-section admin-profile-access">
                    <h3>Управление учётной записью</h3>
                    <div className="admin-profile-actions">
                      <button
                        type="button"
                        className={`outline-button${selectedUser.active ? " admin-profile-danger" : ""}`}
                        disabled={busy}
                        onClick={() => selectedUser.active ? setBlockTarget(selectedUser) : void patchUser(selectedUser, { active: true })}
                      >
                        <Ban size={15} /> {selectedUser.active ? "Заблокировать" : "Разблокировать"}
                      </button>
                      <button type="button" className="outline-button admin-profile-danger" disabled={busy} onClick={() => setDeleteTarget(selectedUser)}>
                        <Trash2 size={15} /> Удалить запись
                      </button>
                    </div>
                  </section>
                )}
              </div>
            </>
          ) : (
            <div className="admin-directory-empty"><UsersRound size={20} /> {loading ? "Загружаем данные…" : "Выберите сотрудника в списке."}</div>
          )}
        </section>
      </div>


      {passwordTarget && (
        <PasswordDialog user={passwordTarget} onClose={() => setPasswordTarget(null)} onSubmit={(password) => submitPassword(passwordTarget, password)} />
      )}
      {yougileTokenTarget && (
        <YougileTokenDialog
          user={yougileTokenTarget}
          configured={yougileTokenTarget.yougileTokenConfigured}
          onClose={() => setYougileTokenTarget(null)}
          onSubmit={(token) => submitYougileToken(yougileTokenTarget, token)}
          onRemove={() => removeYougileToken(yougileTokenTarget)}
        />
      )}
      {createOpen && (
        <CreateUserDialog onClose={() => setCreateOpen(false)} onSubmit={submitCreate} />
      )}
      {blockTarget && (
        <ConfirmDialog title="Заблокировать учётную запись?" confirmLabel="Заблокировать"
          onCancel={() => setBlockTarget(null)}
          onConfirm={() => { setBlockTarget(null); void patchUser(blockTarget, { active: false }); }}>
          Сотрудник «{blockTarget.displayName}» потеряет доступ к порталу. Все его активные сессии завершатся.
        </ConfirmDialog>
      )}
      {deleteTarget && (
        <ConfirmDialog
          title="Удалить учётную запись?"
          confirmLabel={pendingId === deleteTarget.id ? "Удаляем…" : "Удалить сотрудника"}
          onCancel={() => { if (!pendingId) setDeleteTarget(null); }}
          onConfirm={() => void deleteUser(deleteTarget)}
        >
          Учётная запись «{deleteTarget.displayName}» ({deleteTarget.login}) будет удалена. Доступ завершится сразу; записи операций и загрузок останутся в истории без привязки к сотруднику.
        </ConfirmDialog>
      )}

      <footer className="page-footer"><span>YouGile Operations Portal <span className="footer-version">{PORTAL_VERSION}</span></span><span>Раздел доступен администраторам</span></footer>
    </section>
  );
}
