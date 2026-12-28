import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  Activity,
  AlertCircle,
  Camera,
  ArrowDownToLine,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  BarChart3,
  BellRing,
  CalendarDays,
  Check,
  ClipboardCheck,
  Clock3,
  CheckCircle2,
  ChevronDown,
  Columns3,
  ClipboardList,
  FileSpreadsheet,
  History,
  LayoutDashboard,
  LogOut,
  LockKeyhole,
  Menu,
  MapPin,
  MessageSquarePlus,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Save,
  ScrollText,
  Search,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  TrendingUp,
  Network,
  UsersRound,
  UserRound, Moon, Sun
} from "lucide-react";
import XlsxAssignmentPage from "./XlsxAssignmentPage.js";
import { SavedCommentTemplatePicker, useSavedCommentTemplates } from "./SavedCommentTemplatePicker";
import CommentTemplatesPage from "./CommentTemplatesPage.js";
import ImportAuditPage from "./ImportAuditPage.js";
import XlsxRemovalPage from "./XlsxRemovalPage.js";
import CommentPage from "./CommentPage.js";
import CoordinationPage from "./CoordinationPage.js";
import CoordinationLandingPage from "./CoordinationLandingPage.js";
import CoordinationSettingsPage from "./CoordinationSettingsPage.js";
import XlsxWorkCheckPage from "./XlsxWorkCheckPage.js";
import R7WorksPage from "./R7WorksPage.js";
import DapsDailyKpiPage from "./DapsDailyKpiPage.js";
import ErrorDiagnostics from "./ErrorDiagnostics.js";
import { operationDiagnosticsPayload, type ErrorDetail } from "./diagnostics.js";
import HistoryPage from "./HistoryPage.js";
import AdminUsersPage from "./AdminUsersPage.js";
import LogsPage from "./LogsPage.js";
import PortalConfigPage from "./PortalConfigPage.js";
import LtpBlocksLogPage from "./LtpBlocksLogPage.js";
import LtpResourcesPage from "./LtpResourcesPage.js";
import MetabaseDashboardPage from "./MetabaseDashboardPage.js";
import LtpShiftReportPage from "./LtpShiftReportPage.js";
import ProductionCalendarPage from "./ProductionCalendarPage.js";
import ProductionCalendarDayPage from "./ProductionCalendarDayPage.js";
import Ltp2CalendarPage from "./Ltp2CalendarPage.js";
import Ltp2VacationSettingsPage from "./Ltp2VacationSettingsPage.js";
import LtpShiftSummaryPage from "./LtpShiftSummaryPage.js";
import { syncSectionUrl, useSectionUrl, type Section } from "./router.js";
import LoginPage, { type PortalUser } from "./LoginPage.js";
import { apiFetch, onSessionExpired } from "./apiClient.js";
import { useStepScroll } from "./useStepScroll.js";
import { countRu, siteForms, taskForms } from "./plural.js";
import { avatarInitial } from "./avatar.js";
import ProfileCalendar from "./ProfileCalendar";
import ActiveOperationsPanel from "./ActiveOperationsPanel.js";
import CompletedOperationsPanel from "./CompletedOperationsPanel.js";
import { PORTAL_VERSION } from "./version";

type Health = "loading" | "ok" | "error";
type SiteLoadState = "loading" | "ready" | "error";
type OnlinePortalUser = { id: string; displayName: string; hasAvatar: boolean };
type PlannedSite = {
  taskId: string;
  siteNumber: string;
  title: string;
  assignedCount: number;
  completed: boolean;
  updatedAt: string | null;
  columnName?: string;
};
type AssignmentUser = { id: string; name: string; status: string | null };
type AssignmentPreview = {
  user: AssignmentUser;
  items: {
    taskId: string;
    siteNumber: string;
    title: string;
    currentUserIds: string[];
    alreadyAssigned: boolean;
    valid: boolean;
  }[];
};
type AssignmentOperation = {
  id: string;
  status: "QUEUED" | "RUNNING" | "SUCCEEDED" | "PARTIAL" | "FAILED" | "CANCELLED";
  total: number;
  completed: number;
  failed: number;
  message: string | null;
  items: { siteId: string; status: string; errorMessage: string | null; details?: ErrorDetail | null }[];
  errorDetails?: ErrorDetail | null;
};
type WorkTypeStatistic = {
  month: string;
  total: number;
  unclassified: number;
  items: { type: "filter" | "balancers" | "bypasses" | "ehw" | "other"; label: string; count: number }[];
};
// Ответ GET /api/sites/in-avr: единый список площадок по столбцам АВР из
// «Конфигурации портала». Карточка на обзоре и страница «Площадки АВР»
// читают один и тот же ответ, поэтому числа у них всегда совпадают.
type AvrSite = PlannedSite & { columnId: string; columnName: string };
type AvrSitesList = {
  columns: { id: string; name: string; count: number }[];
  items: AvrSite[];
  total: number;
  updatedAt: string | null;
  engineerAssignments: { userId: string; name: string; siteCount: number; sites: { siteNumber: string; title: string; source: string; columnName: string | null }[] }[];
};

// adminOnly — пункт показывается только роли ADMIN. Проверка роли есть и в API
// (requireRole), здесь она нужна, чтобы не показывать недоступный раздел.
const navigation: { label: Section; icon: typeof LayoutDashboard; number?: 1 | 2; adminOnly?: boolean }[] = [
  { label: "Управление работами в YouGile", icon: LayoutDashboard },
  { label: "DAPS", icon: Sparkles },
  { label: "1ЛТП", icon: Square, number: 1 },
  { label: "Календарь", icon: CalendarDays },
  { label: "Согласование/Оповещение", icon: BellRing },
  { label: "Учётные записи", icon: UsersRound, adminOnly: true },
  { label: "Логирование", icon: ScrollText, adminOnly: true },
  // Последний пункт списка: конфигурация нужна редко и только администраторам.
  { label: "Конфигурация портала", icon: SlidersHorizontal, adminOnly: true }
];

const workspaceBySection: Partial<Record<Section, string>> = {
  "Управление работами в YouGile": "WORK_MANAGEMENT",
  "DAPS": "DAPS",
  "1ЛТП": "LTP",
  "Календарь": "LTP2",
  "Календарь отпусков": "LTP2",
  "Производственный календарь": "LTP2",
  "График на день": "LTP2",
  "Работы за день": "LTP2",
  "Настройки календаря": "LTP2",
  "Журнал блокировок 1ЛТП": "LTP",
  "Справочник ресурсов 1ЛТП": "LTP",
  "Дашборды Metabase": "LTP",
  "Передача смены 1ЛТП": "LTP",
  "Сводный отчет по смене": "LTP",
  "Ежедневный отчет по KPI": "DAPS",
  "Netbox": "DAPS",
  "Генератор Площадок": "DAPS",
  "Площадки": "WORK_MANAGEMENT",
  "Площадки АВР": "WORK_MANAGEMENT",
  "Массовое назначение инженеров": "WORK_MANAGEMENT",
  "Точечное назначение инженера": "WORK_MANAGEMENT",
  "Снять инженеров": "WORK_MANAGEMENT",
  "Написать комментарий": "WORK_MANAGEMENT",
  "Проверить работы": "WORK_MANAGEMENT",
  "Таблица работ (Р7)": "WORK_MANAGEMENT",
  "Аудит": "WORK_MANAGEMENT",
  "История": "WORK_MANAGEMENT",
  "Настройки": "WORK_MANAGEMENT",
  "Согласование/Оповещение": "COORDINATION",
  "Согласование АВР": "COORDINATION",
  "Настройки согласования АВР": "COORDINATION",
  "Актирование АВР": "COORDINATION",
  "Акт возврата оборудования": "COORDINATION",
  "Формирование письма АВР": "COORDINATION",
  "Настройки актирования АВР": "COORDINATION",
  "Настройки согласования": "COORDINATION",
};

const actions = [
  {
    number: "01",
    title: "Точечное назначение инженера",
    description: "Укажите ФИО, выберите одну площадку и добавьте комментарий к назначению.",
    icon: ArrowUpRight,
    tone: "blue",
    section: "Точечное назначение инженера" as Section
  },
  {
    number: "02",
    title: "Массовое назначение инженеров",
    description: "Выберите площадки и инженера, проверьте план изменений и подтвердите назначение.",
    icon: ArrowUpRight,
    tone: "blue",
    section: "Массовое назначение инженеров" as Section
  },
  {
    number: "03",
    title: "Массовое снятие с площадки",
    description: "Загрузите XLSX или выберите файл из аудита, чтобы проверить назначения для снятия.",
    icon: ArrowDownToLine,
    tone: "violet",
    section: "Снять инженеров" as Section
  },
  {
    number: "04",
    title: "Проверить работы",
    description: "Загрузите XLSX или выберите файл из аудита, чтобы посмотреть последние комментарии по площадкам.",
    icon: ClipboardCheck,
    tone: "green",
    section: "Проверить работы" as Section
  },
  {
    number: "05",
    title: "Написать комментарий",
    description: "Выберите одну или несколько площадок и напишите комментарий в чат задач YouGile.",
    icon: MessageSquarePlus,
    tone: "orange",
    section: "Написать комментарий" as Section
  }
];

// Пока идёт операция в YouGile, сервер отдаёт списки площадок из кэша с флагом
// paused и просит не перечитывать задачи (иначе YouGile отвечает HTTP 429).
// Пока пауза держится, повторяем запрос с этим шагом: как только операции
// закончились, приходит свежий список.
const pausedSitesRetryMs = 4_000;

// Единая формулировка паузы для карточек и списков площадок.
const sitesPausedText = "Обновление приостановлено: идёт операция в YouGile";

function compareSiteNumbers(left: string, right: string): number {
  // Номер остаётся строкой (в нём могут быть ведущие нули), но порядок
  // получается числовым: 21 перед 321, а 021 стабильно рядом с 21.
  const normalizedLeft = left.replace(/^0+(?=\d)/, "");
  const normalizedRight = right.replace(/^0+(?=\d)/, "");
  if (normalizedLeft.length !== normalizedRight.length) return normalizedLeft.length - normalizedRight.length;
  const digitsOrder = normalizedLeft.localeCompare(normalizedRight);
  return digitsOrder || left.localeCompare(right);
}

function SitesPausedNote({ className = "sites-message" }: { className?: string }) {
  return <div className={`${className} sites-message-paused`}>{sitesPausedText}</div>;
}

function App() {
  const [darkTheme, setDarkTheme] = useState(() => {
    try { return localStorage.getItem("portal-theme") === "dark"; }
    catch { return false; }
  });

  function toggleTheme() {
    const next = !darkTheme;
    setDarkTheme(next);
    try { localStorage.setItem("portal-theme", next ? "dark" : "light"); }
    catch { /* The theme still works for the current session. */ }
  }
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try {
      return window.localStorage.getItem("portal-sidebar-collapsed") === "true";
    } catch {
      return false;
    }
  });
  const [sessionUser, setSessionUser] = useState<PortalUser | null>(null);
  const [onlineUsers, setOnlineUsers] = useState<OnlinePortalUser[]>([]);
  // null = проверяем, false = гость, true = вход выполнен.
  const [sessionChecked, setSessionChecked] = useState(false);
  const [section, navigate] = useSectionUrl();
  const [auditScenario, setAuditScenario] = useState<{
    section: "Массовое назначение инженеров" | "Снять инженеров";
    importId: string;
  } | null>(null);
  const scenarioImportId = auditScenario?.section === section ? auditScenario.importId : undefined;

  useEffect(() => {
    setAuditScenario((current) => current?.section === section ? current : null);
  }, [section]);
  const [health, setHealth] = useState<Health>("loading");
  const sessionUserId = sessionUser?.id;
  const canReadSiteSnapshots = sessionUser?.role === "ADMIN" || Boolean(sessionUser?.workspaces.includes("WORK_MANAGEMENT"));
  const yougileConnected = sessionUser?.yougileTokenConfigured ?? false;
  const [sites, setSites] = useState<PlannedSite[]>([]);
  const [siteLoadState, setSiteLoadState] = useState<SiteLoadState>("loading");
  const [siteError, setSiteError] = useState("");
  // true — сервер отдал последний кэш, потому что сейчас идёт операция в YouGile.
  const [sitePaused, setSitePaused] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [siteRefreshKey, setSiteRefreshKey] = useState(0);
  const refreshSites = useCallback(() => setSiteRefreshKey((key) => key + 1), []);
  const [avrSites, setAvrSites] = useState<AvrSitesList | null>(null);
  const [avrLoadState, setAvrLoadState] = useState<SiteLoadState>("loading");
  const [avrError, setAvrError] = useState("");
  const [avrPaused, setAvrPaused] = useState(false);
  const [avrRefreshKey, setAvrRefreshKey] = useState(0);
  const refreshAvrSites = useCallback(() => setAvrRefreshKey((key) => key + 1), []);

  // При загрузке страницы спрашиваем у API, есть ли действующая сессия.
  // Именно это убирает повторный ввод логина и пароля после перезагрузки.
  useEffect(() => {
    const controller = new AbortController();
    apiFetch("/api/auth/session", { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) return null;
        return await response.json() as { user?: PortalUser };
      })
      .then((data) => setSessionUser(data?.user ?? null))
      .catch(() => setSessionUser(null))
      .finally(() => {
        if (!controller.signal.aborted) setSessionChecked(true);
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!sessionUser) { setOnlineUsers([]); return; }
    let cancelled = false;
    let lastActivityAt = Date.now();
    let lastHeartbeatAt = 0;
    const inactivityLimitMs = 90_000;
    const recordActivity = () => {
      lastActivityAt = Date.now();
      void sendHeartbeat();
    };
    const activityEvents: (keyof WindowEventMap)[] = ["pointerdown", "keydown", "input", "scroll", "touchstart"];
    for (const eventName of activityEvents) window.addEventListener(eventName, recordActivity, { passive: true });
    const loadPresence = async () => {
      try {
        const response = await apiFetch("/api/presence");
        if (!response.ok) return;
        const data = await response.json() as { users?: OnlinePortalUser[] };
        if (!cancelled) setOnlineUsers(data.users ?? []);
      } catch { /* присутствие не должно прерывать работу портала */ }
    };
    const sendHeartbeat = async () => {
      const now = Date.now();
      if (document.visibilityState !== "visible" || now - lastActivityAt > inactivityLimitMs || now - lastHeartbeatAt < 25_000) return;
      lastHeartbeatAt = now;
      try { await apiFetch("/api/presence/heartbeat", { method: "POST" }); } catch { /* присутствие необязательно */ }
    };
    void loadPresence();
    void sendHeartbeat();
    const timer = window.setInterval(() => void loadPresence(), 30_000);
    const heartbeatTimer = window.setInterval(() => void sendHeartbeat(), 15_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.clearInterval(heartbeatTimer);
      for (const eventName of activityEvents) window.removeEventListener(eventName, recordActivity);
    };
  }, [sessionUser?.id]);

  // Глобальная обработка 401: apiClient перехватывает любой отказ защищённого
  // эндпоинта и сообщает сюда. Сессия сбрасывается, форма входа показывается на
  // весь экран, а страницы размонтируются и отменяют свои запросы.
  // Адрес не трогаем: после входа пользователь возвращается на тот же раздел,
  // поэтому ссылку с историей можно переслать даже без действующей сессии.
  useEffect(() => onSessionExpired(() => {
    setSessionUser(null);
  }), []);

  const signOut = useCallback(async () => {
    try {
      await apiFetch("/api/auth/logout", { method: "POST" });
    } finally {
      // Выход делаем и при ошибке сети: локально всё равно показываем форму входа.
      setSessionUser(null);
    }
  }, []);

  useEffect(() => {
    setHealth("loading");
    if (!sessionUserId) return;
    const controller = new AbortController();
    let retry: ReturnType<typeof setTimeout> | undefined;
    const check = async () => {
      try {
        const response = await apiFetch("/api/health", { signal: controller.signal, cache: "no-store" });
        if (!response.ok) throw new Error("Backend недоступен");
        const data = await response.json() as { status?: string };
        if (data.status !== "ok") throw new Error("Сервисы недоступны");
        if (!controller.signal.aborted) setHealth("ok");
      } catch {
        if (controller.signal.aborted) return;
        setHealth("error");
        retry = setTimeout(check, 5_000);
      }
    };
    void check();
    return () => {
      controller.abort();
      if (retry) clearTimeout(retry);
    };
  }, [sessionUserId]);

  useEffect(() => {
    setSites([]);
    setSiteLoadState("loading");
    setSiteError("");
    setSitePaused(false);
    if (!sessionUserId || !canReadSiteSnapshots) return;
    const controller = new AbortController();
    let retry: ReturnType<typeof setTimeout> | undefined;
    let cancelled = false;

    const load = () => {
      apiFetch("/api/sites/in-plan", { signal: controller.signal })
        .then(async (response) => {
          if (!response.ok) {
            const error = await response.json().catch(() => null) as { error?: string } | null;
            throw new Error(error?.error ?? "Не удалось загрузить площадки.");
          }
          return response.json() as Promise<{ items: PlannedSite[]; paused?: boolean; refreshing?: boolean }>;
        })
        .then((data) => {
          if (cancelled) return;
          setSites(data.items);
          setSiteLoadState("ready");
          setSiteError("");
          // Сервер приостановил обновление, потому что идёт операция: показываем
          // последний кэш и повторяем запрос, пока операции не закончатся.
          setSitePaused(Boolean(data.paused));
          retry = setTimeout(load, data.paused ? pausedSitesRetryMs : data.refreshing ? pausedSitesRetryMs : 2 * 60_000);
        })
        .catch((error: unknown) => {
          if (cancelled || controller.signal.aborted) return;
          setSiteError(error instanceof Error ? error.message : "Не удалось загрузить площадки.");
          setSiteLoadState("error");
          retry = setTimeout(load, 15_000);
        });
    };

    void load();
    return () => {
      cancelled = true;
      controller.abort();
      if (retry) clearTimeout(retry);
    };
  }, [sessionUserId, canReadSiteSnapshots, siteRefreshKey]);

  // Единый список площадок АВР: служит и карточке на обзоре, и странице
  // «Площадки АВР». Смена столбцов в конфигурации увеличивает avrRefreshKey,
  // поэтому данные перечитываются сразу после сохранения.
  useEffect(() => {
    setAvrSites(null);
    setAvrLoadState("loading");
    setAvrError("");
    setAvrPaused(false);
    if (!sessionUserId || !canReadSiteSnapshots) return;
    const controller = new AbortController();
    let retry: ReturnType<typeof setTimeout> | undefined;
    let cancelled = false;

    const load = () => {
      apiFetch("/api/sites/in-avr", { signal: controller.signal })
        .then(async (response) => {
          if (!response.ok) {
            const error = await response.json().catch(() => null) as { error?: string } | null;
            throw new Error(error?.error ?? "Не удалось загрузить площадки АВР.");
          }
          return response.json() as Promise<AvrSitesList & { paused?: boolean; refreshing?: boolean }>;
        })
        .then((data) => {
          if (cancelled) return;
          setAvrSites(data);
          setAvrLoadState("ready");
          setAvrError("");
          // Как и у списка площадок: во время операции показываем кэш и
          // повторяем запрос, пока операции не закончатся.
          setAvrPaused(Boolean(data.paused));
          retry = setTimeout(load, data.paused ? pausedSitesRetryMs : data.refreshing ? pausedSitesRetryMs : 2 * 60_000);
        })
        .catch((error: unknown) => {
          if (cancelled || controller.signal.aborted) return;
          setAvrError(error instanceof Error ? error.message : "Не удалось загрузить площадки АВР.");
          setAvrLoadState("error");
          retry = setTimeout(load, 15_000);
        });
    };

    void load();
    return () => {
      cancelled = true;
      controller.abort();
      if (retry) clearTimeout(retry);
    };
  }, [sessionUserId, canReadSiteSnapshots, avrRefreshKey]);

  const chooseSection = (label: Section) => {
    setAuditScenario(null);
    navigate(label);
    setMobileNavOpen(false);
  };

  const isAdmin = sessionUser?.role === "ADMIN";
  const visibleNavigation = useMemo(
    () => navigation.filter((item) => {
      if (item.adminOnly) return isAdmin;
      const workspace = workspaceBySection[item.label];
      return isAdmin || !workspace || sessionUser?.workspaces.includes(workspace);
    }),
    [isAdmin, sessionUser]
  );
  // Если роль сменили, пока пользователь сидел в портале, раздел мог остаться
  // открытым — возвращаем на обзор, а не показываем ошибку 403.
  // Проверка именно на sessionUser, а не на !isAdmin: пока сессия проверяется,
  // роль ещё неизвестна, и иначе глубокая ссылка /admin/users потерялась бы при
  // первом рендере. Гость админ-раздел тоже увидеть не может, но форму входа
  // показываем по любой ссылке: после входа раздел откроется, если права есть.
  const isSectionAllowed = (value: Section) => {
    if ((value === "Настройки календаря" || value === "Настройки согласования") && !isAdmin && sessionUser?.role !== "MANAGER") return false;
    const item = navigation.find((candidate) => candidate.label === value);
    const workspace = workspaceBySection[value];
    return (!item?.adminOnly || isAdmin) && (isAdmin || !workspace || (sessionUser?.workspaces.includes(workspace) ?? false));
  };
  const activeSection: Section = sessionUser && !isSectionAllowed(section)
    ? (visibleNavigation[0]?.label ?? "Управление работами в YouGile")
    : section;
  // «Согласование АВР» — подраздел раздела «Согласование/Оповещение»: карточка
  // на странице раздела открывает его по собственному адресу. Подсветка меню
  // и пункт навигации остаются у родительского раздела.
  const parentSectionOf: Partial<Record<Section, Section>> = {
    "Массовое назначение инженеров": "Управление работами в YouGile",
    "Точечное назначение инженера": "Управление работами в YouGile",
    "Снять инженеров": "Управление работами в YouGile",
    "Написать комментарий": "Управление работами в YouGile",
    "Проверить работы": "Управление работами в YouGile",
    "Таблица работ (Р7)": "Управление работами в YouGile",
    "Ежедневный отчет по KPI": "DAPS",
    "Netbox": "DAPS",
    "Генератор Площадок": "DAPS",
    "Журнал блокировок 1ЛТП": "1ЛТП",
    "Справочник ресурсов 1ЛТП": "1ЛТП",
    "Дашборды Metabase": "1ЛТП",
    "Передача смены 1ЛТП": "1ЛТП",
    "Сводный отчет по смене": "1ЛТП",
    "Календарь отпусков": "Календарь",
    "Производственный календарь": "Календарь",
    "График на день": "Календарь",
    "Работы за день": "Календарь",
    "Настройки календаря": "Календарь",
    "Согласование АВР": "Согласование/Оповещение",
    "Настройки согласования АВР": "Согласование/Оповещение",
    "Актирование АВР": "Согласование/Оповещение",
    "Акт возврата оборудования": "Согласование/Оповещение",
    "Формирование письма АВР": "Согласование/Оповещение",
    "Настройки актирования АВР": "Согласование/Оповещение",
    "Настройки согласования": "Согласование/Оповещение"
  };
  const activeNavSection = parentSectionOf[activeSection] ?? activeSection;

  // Адрес приводим к открытому разделу: неизвестный путь, лишний слеш и раздел
  // без прав заменяются корнем через replaceState, без записи в историю.
  useEffect(() => {
    syncSectionUrl(activeSection);
  }, [activeSection]);

  // Заголовок вкладки повторяет раздел: в закладках и истории браузера видно,
  // какая страница портала открыта, а не всегда «Портал операций».
  useEffect(() => {
    if (!sessionUser) {
      document.title = "Портал операций — DAPS";
      return;
    }

    document.title = activeSection === "Управление работами в YouGile"
      ? "Портал операций — YouGile"
      : `${activeSection} — Портал операций`;
  }, [activeSection, sessionUser]);

  if (!sessionChecked) {
    return (
      <div className="session-check">
        <span className="session-check-spinner" />
        <p>Проверяем сессию…</p>
      </div>
    );
  }

  if (!sessionUser) {
    // Гость: либо ещё не вошёл, либо сессия истекла — в обоих случаях нужна форма входа.
    return <LoginPage onAuthenticated={setSessionUser} />;
  }

  return (
    <div className="app-shell" data-theme={darkTheme ? "dark" : undefined}>
      {mobileNavOpen && <button className="mobile-scrim" aria-label="Закрыть меню" onClick={() => setMobileNavOpen(false)} />}
      <aside className={`sidebar ${mobileNavOpen ? "sidebar-open" : ""} ${sidebarCollapsed ? "sidebar-collapsed" : ""}`}>
        <div className="sidebar-brand-row">
          <a className="brand" href="#" onClick={(event) => { event.preventDefault(); chooseSection("Управление работами в YouGile"); }}>
            <span className="brand-mark"><span /><span /><span /><span /></span>
            <span className="brand-copy"><strong>DAPS</strong><small>OPERATIONS PORTAL</small></span>
          </a>
        </div>

        <p className="nav-caption">Menu</p>
        <nav id="portal-sidebar-navigation" className="navigation" aria-label="Основная навигация">
          {visibleNavigation.map(({ label, icon: Icon, number }) => (
            <div className="nav-group" key={label}>
              <button title={sidebarCollapsed ? label : undefined} aria-label={label} className={`nav-link ${activeNavSection === label ? "nav-link-active" : ""}`} onClick={() => chooseSection(label)}>
                {number ? (
                  <span className="nav-numbered-icon" aria-hidden="true">
                    <Icon size={18} strokeWidth={1.8} />
                    <span>{number}</span>
                  </span>
                ) : <Icon size={18} strokeWidth={1.8} aria-hidden="true" />}
                <span className="nav-link-label">{label}</span>
                {["Управление работами в YouGile", "DAPS", "1ЛТП", "Календарь", "Согласование/Оповещение"].includes(label) && <ChevronDown className="nav-chevron" size={14} aria-hidden="true" />}
              </button>
              {["Управление работами в YouGile", "DAPS", "1ЛТП", "Календарь", "Согласование/Оповещение"].includes(label) && activeNavSection === label && !sidebarCollapsed && (
                <div className="nav-submenu" aria-label={`Подразделы: ${label}`}>
                  {(label === "DAPS"
                    ? [
                      { title: "Ежедневный отчет по KPI", section: "Ежедневный отчет по KPI" as Section },
                      { title: "NetBox", section: "Netbox" as Section },
                      { title: "Генератор площадок", section: "Генератор Площадок" as Section }
                    ]
                    : label === "1ЛТП"
                      ? [
                        { title: "Журнал блокировок", section: "Журнал блокировок 1ЛТП" as Section },
                        { title: "Справочник ресурсов", section: "Справочник ресурсов 1ЛТП" as Section },
                        { title: "Дашборды Metabase", section: "Дашборды Metabase" as Section },
                        { title: "Передача смены", section: "Передача смены 1ЛТП" as Section },
                        { title: "Сводный отчет по смене", section: "Сводный отчет по смене" as Section }
                      ]
                      : label === "Календарь"
                        ? [
                          { title: "Календарь отпусков", section: "Календарь отпусков" as Section },
                          { title: "Производственный календарь", section: "Производственный календарь" as Section },
                          { title: "Настройки", section: "Настройки календаря" as Section }
                        ]
                        : label === "Согласование/Оповещение"
                          ? [
                            { title: "Согласование АВР", section: "Согласование АВР" as Section },
                            { title: "Актирование АВР", section: "Актирование АВР" as Section },
                            { title: "Настройки согласования", section: "Настройки согласования" as Section }
                          ]
                          : actions).filter(({ section }) => isSectionAllowed(section)).map(({ title, section }) => (
                    <button key={section} type="button" className={`nav-sub-link ${activeSection === section ? "nav-sub-link-active" : ""}`} onClick={() => chooseSection(section)}>
                      <span>{title}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))}
          <div className="nav-personal">
            <button type="button" title={sidebarCollapsed ? "Личный кабинет" : undefined} aria-label="Личный кабинет"
              aria-current={activeSection === "Личный кабинет" ? "page" : undefined}
              className={`nav-link ${activeSection === "Личный кабинет" ? "nav-link-active" : ""}`}
              onClick={() => chooseSection("Личный кабинет")}>
              <UserRound size={18} strokeWidth={1.8} aria-hidden="true" />
              <span className="nav-link-label">Личный кабинет</span>
            </button>
            <button type="button" className="nav-link" title={darkTheme ? "Включить светлую тему" : "Включить тёмную тему"}
              aria-label="Тёмная тема" aria-pressed={darkTheme} onClick={toggleTheme}>
              {darkTheme ? <Sun size={18} strokeWidth={1.8} aria-hidden="true" /> : <Moon size={18} strokeWidth={1.8} aria-hidden="true" />}
              <span className="nav-link-label">{darkTheme ? "Светлая тема" : "Тёмная тема"}</span>
            </button>
          </div>
        </nav>

        <div className="sidebar-bottom">
          <div className="sidebar-profile-card">
            <button className="profile" type="button" onClick={() => chooseSection("Личный кабинет")}
              aria-label={`Личный кабинет · ${sessionUser.displayName}`} title={sessionUser.displayName}>
              <span className="profile-avatar" aria-hidden="true">{sessionUser.avatarData ? <img src={sessionUser.avatarData} alt="" /> : avatarInitial(sessionUser.displayName)}</span>
              <span className="profile-copy"><strong>{sessionUser.displayName}</strong><small>{sessionUser.login}</small></span>
            </button>
            <button className="sidebar-profile-logout" type="button" onClick={() => void signOut()} aria-label="Выйти из портала" title="Выйти из портала">
              <LogOut size={15} aria-hidden="true" />
            </button>
          </div>
        </div>
      </aside>

      <button
        type="button"
        className="sidebar-collapse-button"
        aria-label={sidebarCollapsed ? "Развернуть меню" : "Свернуть меню"}
        aria-expanded={!sidebarCollapsed}
        aria-controls="portal-sidebar-navigation"
        title={sidebarCollapsed ? "Развернуть меню" : "Свернуть меню"}
        onClick={() => setSidebarCollapsed((collapsed) => {
          const next = !collapsed;
          try { window.localStorage.setItem("portal-sidebar-collapsed", String(next)); } catch { /* хранилище может быть отключено */ }
          return next;
        })}
      >
        {sidebarCollapsed ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}
      </button>

      <main className="main-area">
        <header className="topbar">
          <button className="icon-button mobile-menu" aria-label="Открыть меню" onClick={() => setMobileNavOpen(true)}><Menu size={19} /></button>
          <div className="breadcrumbs"><span>Портал операций</span><span className="crumb-separator">/</span><strong>{activeSection}</strong></div>
          <div className="topbar-actions">
            <div className={`service-status status-${health}`}><span className="status-dot" />{health === "ok" ? "API и сервисы доступны" : health === "loading" ? "Проверка API" : "API не подключён"}</div>
            <div className="topbar-avatars" aria-label={`Вы и пользователи в сети: ${onlineUsers.map((user) => user.displayName).join(", ") || "только вы"}`}>
              <button className="topbar-profile-button" type="button" aria-label="Открыть личный кабинет" title="Личный кабинет" onClick={() => chooseSection("Личный кабинет")}>
                <span className="topbar-avatar">{sessionUser.avatarData ? <img src={sessionUser.avatarData} alt="" /> : avatarInitial(sessionUser.displayName)}</span>
              </button>
              {onlineUsers.slice(0, 5).map((user) => (
                <span className="topbar-online-avatar" key={user.id} title={user.displayName} aria-label={user.displayName}>
                  {user.hasAvatar ? <img src={`/api/presence/${encodeURIComponent(user.id)}/avatar`} alt="" /> : avatarInitial(user.displayName)}
                </span>
              ))}
              {onlineUsers.length > 5 && <span className="topbar-avatar-overflow" title={onlineUsers.slice(5).map((user) => user.displayName).join(", ")}>+{onlineUsers.length - 5}</span>}
            </div>
          </div>
        </header>

        <div className="page-content">
          {activeSection === "Управление работами в YouGile" && !yougileConnected && health !== "loading" && (
            <div className="yougile-offline-banner">
              <AlertCircle size={16} />
              <div>
                <strong>Портал не подключён к YouGile</strong>
                <span>
                  Для вашей учётной записи не настроен личный токен YouGile. Обратитесь к администратору,
                  чтобы добавить токен в разделе «Учётные записи».
                </span>
              </div>
            </div>
          )}
          {activeSection === "Личный кабинет" ? (
            <ProfilePage user={sessionUser} onBack={() => chooseSection("Управление работами в YouGile")} onUserUpdated={(patch) => setSessionUser((user) => user ? { ...user, ...patch } : user)} />
          ) : activeSection === "Управление работами в YouGile" ? (
            <Overview
              onNavigate={chooseSection}
              health={health}
              sites={sites}
              siteLoadState={siteLoadState}
              siteError={siteError}
              sitePaused={sitePaused}
              avrSites={avrSites}
              avrLoadState={avrLoadState}
              avrError={avrError}
              avrPaused={avrPaused}
            />
          ) : activeSection === "DAPS" ? (
            <DapsLandingPage onNavigate={chooseSection} />
          ) : activeSection === "1ЛТП" ? (
            <LtpLandingPage onOpenLog={() => chooseSection("Журнал блокировок 1ЛТП")} onOpenResources={() => chooseSection("Справочник ресурсов 1ЛТП")} onOpenMetabase={() => chooseSection("Дашборды Metabase")} onOpenShiftReport={() => chooseSection("Передача смены 1ЛТП")} onOpenShiftSummary={() => chooseSection("Сводный отчет по смене")} />
          ) : activeSection === "Календарь" ? (
            <section className="section-view">
              <div className="section-hero">
                <span className="section-hero-icon" aria-hidden="true"><LayoutDashboard size={22} /></span>
                <div><h1>Календарь</h1></div>
              </div>
              <section className="actions-grid daps-card-grid" aria-label="Инструменты календаря">
                <button className="action-card" type="button" onClick={() => chooseSection("Календарь отпусков")}>
                  <div className="action-card-top"><span className="action-icon blue"><CalendarDays size={19} /></span></div>
                  <h3>Календарь отпусков</h3>
                  <span className="action-link">Открыть календарь <ArrowRight size={15} /></span>
                </button>
                <button className="action-card" type="button" onClick={() => chooseSection("Производственный календарь")}>
                  <div className="action-card-top"><span className="action-icon green"><CalendarDays size={19} /></span></div>
                  <h3>Производственный календарь</h3>
                  <span className="action-link">Открыть календарь <ArrowRight size={15} /></span>
                </button>
              </section>
              {isSectionAllowed("Настройки календаря") && (
                <>
                  <div className="section-heading ltp2-settings-heading"><h2 id="ltp2-settings-heading">Инструменты</h2></div>
                  <section className="actions-grid daps-card-grid" aria-labelledby="ltp2-settings-heading">
                    <button className="action-card" type="button" onClick={() => chooseSection("Настройки календаря")}>
                      <div className="action-card-top"><span className="action-icon orange"><Settings2 size={19} /></span></div>
                      <h3>Настройки</h3>
                      <span className="action-link">Открыть настройки <ArrowRight size={15} /></span>
                    </button>
                  </section>
                </>
              )}
              <footer className="page-footer">
                <span>YouGile Operations Portal <span className="footer-version">{PORTAL_VERSION}</span></span>
              </footer>
            </section>
          ) : activeSection === "Производственный календарь" ? (
            <ProductionCalendarPage canEdit={isAdmin || sessionUser.role === "MANAGER"}
              initialMonth={new URLSearchParams(window.location.search).get("month")}
              onBack={() => chooseSection("Календарь")}
              onOpenDay={(date) => {
                navigate("Производственный календарь", { replace: true, search: new URLSearchParams({ month: date.slice(0, 7) }) });
                navigate("График на день", { search: new URLSearchParams({ date }) });
              }}
              onOpenWorks={(date, position) => {
                navigate("Производственный календарь", { replace: true, search: new URLSearchParams({ month: date.slice(0, 7) }) });
                navigate("Работы за день", { search: new URLSearchParams({ date, position: String(position) }) });
              }} />
          ) : activeSection === "График на день" || activeSection === "Работы за день" ? (
            <ProductionCalendarDayPage key={`${activeSection}${window.location.search}`} date={new URLSearchParams(window.location.search).get("date")}
              position={activeSection === "Работы за день" ? new URLSearchParams(window.location.search).get("position") : undefined}
              onBack={(month) => navigate("Производственный календарь", { search: new URLSearchParams(month ? { month } : {}) })} />
          ) : activeSection === "Календарь отпусков" ? (
            <Ltp2CalendarPage userId={sessionUser.id} canEdit={sessionUser.role !== "VIEWER"} canEditTeam={sessionUser.role === "MANAGER"} onBack={() => chooseSection("Календарь")} />
          ) : activeSection === "Настройки календаря" ? (
            <Ltp2VacationSettingsPage onBack={() => chooseSection("Календарь")} />
          ) : activeSection === "Журнал блокировок 1ЛТП" ? (
            <LtpBlocksLogPage onBack={() => chooseSection("1ЛТП")} canEdit={sessionUser.role !== "VIEWER"} />
          ) : activeSection === "Справочник ресурсов 1ЛТП" ? (
            <LtpResourcesPage onBack={() => chooseSection("1ЛТП")} canEdit={sessionUser.role !== "VIEWER"} />
          ) : activeSection === "Дашборды Metabase" ? (
            <MetabaseDashboardPage onBack={() => chooseSection("1ЛТП")} />
          ) : activeSection === "Передача смены 1ЛТП" ? (
            <LtpShiftReportPage onBack={() => chooseSection("1ЛТП")} canEdit={sessionUser.role !== "VIEWER"} />
          ) : activeSection === "Сводный отчет по смене" ? (
            <LtpShiftSummaryPage onBack={() => chooseSection("1ЛТП")} />
          ) : activeSection === "Ежедневный отчет по KPI" ? (
            <DapsDailyKpiPage canEdit={sessionUser.role !== "VIEWER"} onBack={() => chooseSection("DAPS")} />
          ) : activeSection === "Netbox" ? (
            <NetboxPage onBack={() => chooseSection("DAPS")} />
          ) : activeSection === "Генератор Площадок" ? (
            <DapsSiteGeneratorPage canEdit={sessionUser.role !== "VIEWER"} onBack={() => chooseSection("DAPS")} />
          ) : activeSection === "Согласование/Оповещение" ? (
            <CoordinationLandingPage onNavigate={chooseSection} showSettings={isSectionAllowed("Настройки согласования")} />
          ) : activeSection === "Согласование АВР" ? (
            <CoordinationPage
              key="approval"
              onBack={() => chooseSection("Согласование/Оповещение")}
              onSettings={() => chooseSection("Настройки согласования АВР")}
            />
          ) : activeSection === "Настройки согласования АВР" ? (
            <CoordinationSettingsPage key="approval" scenario="approval" canManageCcDirectory={isAdmin} canEditDefaults={sessionUser.role !== "VIEWER"} onBack={() => chooseSection("Согласование АВР")} />
          ) : activeSection === "Актирование АВР" || activeSection === "Акт возврата оборудования" || activeSection === "Формирование письма АВР" ? (
            <CoordinationPage
              key="acts"
              scenario="acts"
              attachmentDraftOwner={sessionUser.id}
              actScenario={activeSection === "Актирование АВР" ? undefined : activeSection}
              canSendAct={sessionUser.role !== "VIEWER"}
              onBack={() => chooseSection(activeSection === "Актирование АВР" ? "Согласование/Оповещение" : "Актирование АВР")}
              onSettings={() => chooseSection("Настройки актирования АВР")}
            />
          ) : activeSection === "Настройки актирования АВР" ? (
            <CoordinationSettingsPage key="acts" scenario="acts" canManageCcDirectory={isAdmin}
              canEditDefaults={sessionUser.role !== "VIEWER"} onBack={() => chooseSection("Актирование АВР")} />
          ) : activeSection === "Настройки согласования" ? (
            <CoordinationSettingsPage key="workspace" canManageCcDirectory={isAdmin}
              canEditDefaults={sessionUser.role !== "VIEWER"} onBack={() => chooseSection("Согласование/Оповещение")} />
          ) : activeSection === "Площадки" ? (
            <SitesPage sites={sites} loadState={siteLoadState} error={siteError} paused={sitePaused} />
          ) : activeSection === "Площадки АВР" ? (
            <AvrSitesPage avrSites={avrSites} loadState={avrLoadState} error={avrError} paused={avrPaused} />
          ) : activeSection === "Массовое назначение инженеров" ? (
            <XlsxAssignmentPage key={scenarioImportId ?? "assign"} initialImportId={scenarioImportId} onComplete={refreshSites} />
          ) : activeSection === "Точечное назначение инженера" ? (
            <AssignmentPage sites={sites} loadState={siteLoadState} avrSites={avrSites} avrLoadState={avrLoadState} onComplete={refreshSites} pointMode />
          ) : activeSection === "Снять инженеров" ? (
            <XlsxRemovalPage key={scenarioImportId ?? "remove"} initialImportId={scenarioImportId} onComplete={refreshSites} />
          ) : activeSection === "Написать комментарий" ? (
            <CommentPage
              sites={sites}
              loadState={siteLoadState}
              siteError={siteError}
              paused={sitePaused}
              onComplete={refreshSites}
              onOpenHistory={() => chooseSection("История")}
            />
          ) : activeSection === "Проверить работы" ? (
            <XlsxWorkCheckPage />
          ) : activeSection === "Таблица работ (Р7)" ? (
            <R7WorksPage
              onBack={() => chooseSection("Управление работами в YouGile")}
              onOpenAudit={() => chooseSection("Аудит")}
              onOpenScenario={(scenario, importId) => {
                const destination = scenario === "assign" ? "Массовое назначение инженеров" : "Снять инженеров";
                chooseSection(destination);
                setAuditScenario({ section: destination, importId });
              }}
              canSave={sessionUser.role !== "VIEWER"}
            />
          ) : activeSection === "Настройки" ? (
            <CommentTemplatesPage />
          ) : activeSection === "Аудит" ? (
            <ImportAuditPage />
          ) : activeSection === "История" ? (
            <HistoryPage />
          ) : activeSection === "Учётные записи" ? (
            // activeSection уже проверен на роль выше, поэтому сюда попадает только ADMIN.
            <AdminUsersPage
              currentUser={sessionUser}
              onCurrentUserTokenChanged={(configured) => {
                setSessionUser((user) => user ? { ...user, yougileTokenConfigured: configured } : user);
              }}
            />
          ) : activeSection === "Логирование" ? (
            // Раздел adminOnly, поэтому сюда попадает только ADMIN.
            <LogsPage />
          ) : activeSection === "Конфигурация портала" ? (
            // Раздел adminOnly, поэтому сюда попадает только ADMIN.
            // Смена столбца плана меняет источник списка площадок — просим
            // обзор перечитать его сразу после сохранения.
            <PortalConfigPage onPlanColumnChanged={refreshSites} onAvrColumnsChanged={refreshAvrSites} />
          ) : (
            <SectionPage section={activeSection} health={health} />
          )}
        </div>
      </main>
    </div>
  );
}

function ProfilePage({ user, onBack, onUserUpdated }: { user: PortalUser; onBack: () => void; onUserUpdated: (patch: Partial<PortalUser>) => void }) {
  const [displayName, setDisplayName] = useState(user.displayName);
  const [avatarData, setAvatarData] = useState<string | null>(user.avatarData ?? null);
  const [profileBusy, setProfileBusy] = useState(false);
  const [profileError, setProfileError] = useState("");
  const [profileNotice, setProfileNotice] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [repeatPassword, setRepeatPassword] = useState("");
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [passwordError, setPasswordError] = useState("");
  const [passwordNotice, setPasswordNotice] = useState("");
  const roleLabels: Record<string, string> = { ADMIN: "Администратор", OPERATOR: "Оператор", MANAGER: "Руководитель", VIEWER: "Наблюдатель" };
  const workspaceLabels: Record<string, string> = {
    WORK_MANAGEMENT: "Управление работами в YouGile",
    COORDINATION: "Согласование и оповещения",
    DAPS: "DAPS",
    LTP: "1ЛТП",
    LTP2: "Календарь"
  };

  const selectAvatar = async (file?: File) => {
    setProfileError(""); setProfileNotice("");
    if (!file) return;
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) { setProfileError("Поддерживаются изображения PNG, JPEG и WebP."); return; }
    const reader = new FileReader();
    reader.onload = () => setAvatarData(typeof reader.result === "string" ? reader.result : null);
    reader.onerror = () => setProfileError("Не удалось прочитать изображение.");
    reader.readAsDataURL(file);
  };

  const saveProfile = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setProfileBusy(true); setProfileError(""); setProfileNotice("");
    try {
      const response = await apiFetch("/api/profile", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ displayName: displayName.trim(), avatarData }) });
      const data = await response.json() as { user?: { displayName: string; avatarData: string | null }; error?: string };
      if (!response.ok || !data.user) throw new Error(data.error ?? "Не удалось сохранить профиль.");
      setDisplayName(data.user.displayName); setAvatarData(data.user.avatarData); onUserUpdated(data.user); setProfileNotice("Профиль сохранён.");
    } catch (error) { setProfileError(error instanceof Error ? error.message : "Не удалось сохранить профиль."); }
    finally { setProfileBusy(false); }
  };

  const changePassword = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setPasswordError(""); setPasswordNotice("");
    if (newPassword.length < 8) { setPasswordError("Новый пароль должен быть не короче 8 символов."); return; }
    if (newPassword !== repeatPassword) { setPasswordError("Новые пароли не совпадают."); return; }
    setPasswordBusy(true);
    try {
      const response = await apiFetch("/api/profile/password", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ currentPassword, newPassword }) });
      const data = await response.json() as { error?: string };
      if (!response.ok) throw new Error(data.error ?? "Не удалось изменить пароль.");
      setCurrentPassword(""); setNewPassword(""); setRepeatPassword(""); setPasswordNotice("Пароль изменён.");
    } catch (error) { setPasswordError(error instanceof Error ? error.message : "Не удалось изменить пароль."); }
    finally { setPasswordBusy(false); }
  };

  return (
    <section className="section-view profile-page">
      <div className="eyebrow"><span className="eyebrow-line" /> УЧЁТНАЯ ЗАПИСЬ</div>
      <div className="section-hero">
        <span className="section-hero-icon"><UserRound size={22} /></span>
        <div className="profile-heading-copy"><h1>Личный кабинет</h1><p>Ваш профиль и параметры доступа к порталу.</p></div>
        <button className="text-button profile-back" type="button" onClick={onBack}><ArrowLeft size={15} />Назад</button>
      </div>

      <section className="profile-overview panel">
        <span className="profile-large-avatar">{avatarData ? <img src={avatarData} alt="" /> : avatarInitial(displayName || user.displayName)}</span>
        <div className="profile-overview-copy"><span className="profile-kicker">ПРОФИЛЬ ПОЛЬЗОВАТЕЛЯ</span><h2>{displayName}</h2><p>@{user.login}</p></div>
        <span className="profile-role-pill">{roleLabels[user.role] ?? user.role}</span>
      </section>

      <div className="profile-details-grid">
        <section className="profile-detail-card panel">
          <div className="profile-card-heading"><span className="profile-card-icon"><UserRound size={16} /></span><div><h2>Личные данные</h2><p>Имя и фото вашего профиля</p></div></div>
          <form className="profile-edit-form" onSubmit={(event) => void saveProfile(event)}>
            <label className="profile-field"><span>Отображаемое имя</span><input value={displayName} maxLength={120} onChange={(event) => setDisplayName(event.target.value)} required /></label>
            <div className="profile-photo-controls"><label className="outline-button profile-upload-button"><Camera size={14} />Загрузить фото<input type="file" accept="image/png,image/jpeg,image/webp" onChange={(event) => { void selectAvatar(event.target.files?.[0]); event.currentTarget.value = ""; }} /></label>{avatarData && <button className="text-button profile-remove-photo" type="button" onClick={() => { setAvatarData(null); setProfileNotice(""); }}>Удалить фото</button>}<small>PNG, JPEG или WebP</small></div>
            <dl className="profile-data-list"><div><dt>Логин</dt><dd>{user.login}</dd></div><div><dt>Роль в портале</dt><dd>{roleLabels[user.role] ?? user.role}</dd></div></dl>
            {profileError && <p className="profile-form-message is-error">{profileError}</p>}{profileNotice && <p className="profile-form-message">{profileNotice}</p>}
            <button className="btn-primary profile-save-button" type="submit" disabled={profileBusy}><Save size={14} />{profileBusy ? "Сохраняем…" : "Сохранить профиль"}</button>
          </form>
        </section>
        <section className="profile-detail-card panel profile-access-card">
          <div className="profile-card-heading"><span className="profile-card-icon profile-card-icon-green"><ShieldCheck size={16} /></span><div><h2>Доступ и подключения</h2><p>Настройки, связанные с вашей работой</p></div></div>
          <div className="profile-connection-row"><span className={`profile-connection-dot ${user.yougileTokenConfigured ? "is-connected" : ""}`} /><div><strong>YouGile</strong><small>{user.yougileTokenConfigured ? "Личный токен настроен" : "Токен не настроен · обратитесь к администратору"}</small></div><span className={`profile-connection-state ${user.yougileTokenConfigured ? "is-connected" : ""}`}>{user.yougileTokenConfigured ? "Подключён" : "Не подключён"}</span></div>
          <div className="profile-access-list"><strong>Рабочие пространства</strong><div>{user.role === "ADMIN" ? <span className="profile-access-chip">Все разделы портала</span> : user.workspaces.length ? user.workspaces.map((workspace) => <span className="profile-access-chip" key={workspace}>{workspaceLabels[workspace] ?? workspace}</span>) : <span className="profile-empty-access">Доступные пространства не назначены</span>}</div></div>
        </section>
        <section className="profile-detail-card panel profile-password-card">
          <div className="profile-card-heading"><span className="profile-card-icon"><LockKeyhole size={16} /></span><div><h2>Смена пароля</h2><p>Для подтверждения потребуется текущий пароль</p></div></div>
          <form className="profile-edit-form" onSubmit={(event) => void changePassword(event)}>
            <label className="profile-field"><span>Текущий пароль</span><input type="password" autoComplete="current-password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} required /></label>
            <label className="profile-field"><span>Новый пароль</span><input type="password" autoComplete="new-password" minLength={8} value={newPassword} onChange={(event) => setNewPassword(event.target.value)} required /><small>Не короче 8 символов</small></label>
            <label className="profile-field"><span>Повторите новый пароль</span><input type="password" autoComplete="new-password" value={repeatPassword} onChange={(event) => setRepeatPassword(event.target.value)} required /></label>
            {passwordError && <p className="profile-form-message is-error">{passwordError}</p>}{passwordNotice && <p className="profile-form-message">{passwordNotice}</p>}
            <button className="btn-primary profile-save-button" type="submit" disabled={passwordBusy}><LockKeyhole size={14} />{passwordBusy ? "Обновляем…" : "Изменить пароль"}</button>
          </form>
        </section>
        <ProfileCalendar key={user.id} userId={user.id} />
      </div>
      <footer className="page-footer"><span>YouGile Operations Portal <span className="footer-version">{PORTAL_VERSION}</span></span><span>Личный кабинет</span></footer>
    </section>
  );
}

function LtpLandingPage({ onOpenLog, onOpenResources, onOpenMetabase, onOpenShiftReport, onOpenShiftSummary }: { onOpenLog: () => void; onOpenResources: () => void; onOpenMetabase: () => void; onOpenShiftReport: () => void; onOpenShiftSummary: () => void }) {
  return (
    <section className="section-view">
      <div className="eyebrow"><span className="eyebrow-line" /> 1ЛТП</div>
      <div className="section-hero">
        <span className="section-hero-icon"><LayoutDashboard size={22} /></span>
        <div><h1>1ЛТП</h1><p>Рабочее пространство.</p></div>
      </div>
      <section className="actions-grid daps-card-grid" aria-label="Основные карточки 1ЛТП">
        <button type="button" className="action-card" onClick={onOpenLog}>
          <div className="action-card-top"><span className="action-icon green"><FileSpreadsheet size={19} /></span></div>
          <h3>Журнал блокировок 1ЛТП</h3>
          <p>Поиск ресурса, обработка отчётов CSV и ZIP, аналитика блокировок.</p>
          <span className="action-link">Открыть журнал <ArrowRight size={15} /></span>
        </button>
        <button type="button" className="action-card" onClick={onOpenShiftReport}>
          <div className="action-card-top"><span className="action-icon green"><ClipboardList size={19} /></span></div>
          <h3>Передача смены</h3>
          <p>Заполнение показателей и событий для передачи следующей смене.</p>
          <span className="action-link">Открыть отчёт <ArrowRight size={15} /></span>
        </button>
        <button type="button" className="action-card" onClick={onOpenShiftSummary}>
          <div className="action-card-top"><span className="action-icon green"><BarChart3 size={19} /></span></div>
          <h3>Сводный отчет по смене</h3>
          <p>Показатели всех сохранённых смен в одной таблице.</p>
          <span className="action-link">Открыть сводку <ArrowRight size={15} /></span>
        </button>
      </section>
      <section className="section-heading">
        <div><h2>Инструменты</h2><p>Справочники и настройки рабочего пространства.</p></div>
      </section>
      <section className="actions-grid daps-card-grid" aria-label="Инструменты 1ЛТП">
        <button type="button" className="action-card" onClick={onOpenResources}>
          <div className="action-card-top"><span className="action-icon green"><FileSpreadsheet size={19} /></span></div>
          <h3>Справочник ресурсов и SNI</h3>
          <p>Загрузка XLSX и обновление справочника для журнала блокировок.</p>
          <span className="action-link">Открыть справочник <ArrowRight size={15} /></span>
        </button>
        <button type="button" className="action-card" onClick={onOpenMetabase}>
          <div className="action-card-top"><span className="action-icon green"><BarChart3 size={19} /></span></div>
          <h3>Дашборды Metabase</h3>
          <p>Аналитика 1ЛТП в интерактивных дашбордах.</p>
          <span className="action-link">Открыть дашборды <ArrowRight size={15} /></span>
        </button>
      </section>
      <footer className="page-footer"><span>YouGile Operations Portal <span className="footer-version">{PORTAL_VERSION}</span></span><span>Портал управления операциями</span></footer>
    </section>
  );
}

function DapsLandingPage({ onNavigate }: { onNavigate: (section: Section) => void }) {
  return (
    <section className="section-view">
      <div className="eyebrow"><span className="eyebrow-line" /> DAPS</div>
      <div className="section-hero">
        <span className="section-hero-icon"><Sparkles size={22} /></span>
        <div><h1>DAPS</h1><p>Рабочее пространство ежедневного контроля KPI.</p></div>
      </div>
      <section className="section-heading">
        <div><h2>Инструменты</h2><p>Ежедневная сводка показателей и сетевые данные площадок.</p></div>
      </section>
      <section className="actions-grid daps-card-grid">
        <button className="action-card" onClick={() => onNavigate("Ежедневный отчет по KPI")}>
          <div className="action-card-top"><span className="action-icon green"><TrendingUp size={19} /></span></div>
          <h3>Ежедневный отчет по KPI</h3>
          <p>Сводка показателей за день, месячные средние и динамика КПЭ К3.</p>
          <span className="action-link">Открыть отчёт <ArrowRight size={15} /></span>
        </button>
        <button className="action-card" onClick={() => onNavigate("Netbox")}>
          <div className="action-card-top"><span className="action-icon green"><Network size={19} /></span></div>
          <h3>Netbox</h3>
          <p>Просмотр портов ОС и байпаса по номеру площадки.</p>
          <span className="action-link">Открыть Netbox <ArrowRight size={15} /></span>
        </button>
        <button className="action-card" onClick={() => onNavigate("Генератор Площадок")}>
          <div className="action-card-top"><span className="action-icon green"><MapPin size={19} /></span></div>
          <h3>Генератор Площадок</h3>
          <p>Рабочее место для подготовки новых площадок.</p>
          <span className="action-link">Открыть генератор <ArrowRight size={15} /></span>
        </button>
      </section>
      <footer className="page-footer"><span>YouGile Operations Portal <span className="footer-version">{PORTAL_VERSION}</span></span><span>Портал управления операциями</span></footer>
    </section>
  );
}

function DapsSiteGeneratorPage({ onBack, canEdit }: { onBack: () => void; canEdit: boolean }) {
  type SitePreview = { site: { id: number; name: string; slug: string }; counts: { cables: number; devices: number; racks: number } };
  type GeneratorSiteCheck = { site: { id: number; name: string; slug: string }; deviceCount: number; empty: boolean };
  type GeneratorPlanPreview = {
    previewId: string;
    site: { id: number; name: string; slug: string };
    files: { specification?: string; facades?: string };
    counts: { devices: number; racks: number; placements: number; deviceTypesToCreate: number; manufacturerToCreate: boolean; ignoredSpecificationItems: number; chassisOnlyDevices: number };
    deviceTypesToCreate: { model: string; height: number }[];
    ignoredItems: { name: string; quantity: number }[];
    chassisOnlyDevices: string[];
    roomsWithoutLocation: string[];
  };
  const [siteNumber, setSiteNumber] = useState("");
  const [lookupState, setLookupState] = useState<"idle" | "loading" | "found" | "missing" | "error">("idle");
  const [lookupError, setLookupError] = useState("");
  const [preview, setPreview] = useState<SitePreview | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmValue, setConfirmValue] = useState("");
  const [clearing, setClearing] = useState(false);
  const [clearError, setClearError] = useState("");
  const [clearNotice, setClearNotice] = useState("");
  const [uploadSiteNumber, setUploadSiteNumber] = useState("");
  const [generatorSiteState, setGeneratorSiteState] = useState<"idle" | "loading" | "found" | "missing" | "occupied" | "error">("idle");
  const [generatorSiteCheck, setGeneratorSiteCheck] = useState<GeneratorSiteCheck | null>(null);
  const [generatorError, setGeneratorError] = useState("");
  const [specificationFile, setSpecificationFile] = useState<File | null>(null);
  const [facadesFile, setFacadesFile] = useState<File | null>(null);
  const [generatorPlan, setGeneratorPlan] = useState<GeneratorPlanPreview | null>(null);
  const [generatorConfirmOpen, setGeneratorConfirmOpen] = useState(false);
  const [generatorBusy, setGeneratorBusy] = useState<"preview" | "create" | null>(null);
  const [generatorResult, setGeneratorResult] = useState("");
  const specificationInputRef = useRef<HTMLInputElement>(null);
  const facadesInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const slug = siteNumber.trim();
    setPreview(null);
    setLookupError("");
    setClearError("");
    setClearNotice("");
    if (!slug) { setLookupState("idle"); return; }
    const controller = new AbortController();
    setLookupState("loading");
    const timer = window.setTimeout(() => {
      apiFetch(`/api/daps/netbox/site/clear-preview?slug=${encodeURIComponent(slug)}`, { signal: controller.signal })
        .then(async (response) => {
          const data = await response.json() as { found?: boolean; site?: SitePreview["site"]; counts?: SitePreview["counts"]; error?: string };
          if (!response.ok) throw new Error(data.error ?? "Не удалось найти площадку в NetBox.");
          if (!data.found || !data.site || !data.counts) { setLookupState("missing"); return; }
          setPreview({ site: data.site, counts: data.counts });
          setLookupState("found");
        })
        .catch((error: unknown) => {
          if (!controller.signal.aborted) {
            setLookupError(error instanceof Error ? error.message : "Не удалось найти площадку в NetBox.");
            setLookupState("error");
          }
        });
    }, 450);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [siteNumber]);

  useEffect(() => {
    const slug = uploadSiteNumber.trim();
    setGeneratorSiteCheck(null);
    setGeneratorError("");
    setGeneratorPlan(null);
    setGeneratorResult("");
    setGeneratorConfirmOpen(false);
    if (!slug) { setGeneratorSiteState("idle"); return; }
    const controller = new AbortController();
    setGeneratorSiteState("loading");
    const timer = window.setTimeout(() => {
      apiFetch(`/api/daps/netbox/site/generator/check?slug=${encodeURIComponent(slug)}`, { signal: controller.signal })
        .then(async (response) => {
          const data = await response.json() as { found?: boolean; site?: GeneratorSiteCheck["site"]; deviceCount?: number; empty?: boolean; error?: string };
          if (!response.ok) throw new Error(data.error ?? "Не удалось проверить площадку в NetBox.");
          if (!data.found || !data.site) { setGeneratorSiteState("missing"); return; }
          const check = { site: data.site, deviceCount: data.deviceCount ?? 0, empty: Boolean(data.empty) };
          setGeneratorSiteCheck(check);
          setGeneratorSiteState(check.empty ? "found" : "occupied");
        })
        .catch((error: unknown) => {
          if (!controller.signal.aborted) {
            setGeneratorError(error instanceof Error ? error.message : "Не удалось проверить площадку в NetBox.");
            setGeneratorSiteState("error");
          }
        });
    }, 450);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [uploadSiteNumber]);

  const previewSiteGeneration = async () => {
    if (!generatorSiteCheck?.empty || !specificationFile || !facadesFile || generatorBusy) return;
    setGeneratorBusy("preview");
    setGeneratorError("");
    setGeneratorPlan(null);
    setGeneratorResult("");
    try {
      const form = new FormData();
      form.append("specification", specificationFile);
      form.append("facades", facadesFile);
      const response = await apiFetch(`/api/daps/netbox/site/generator/preview?slug=${encodeURIComponent(generatorSiteCheck.site.slug)}`, { method: "POST", body: form });
      const data = await response.json() as GeneratorPlanPreview & { error?: string };
      if (!response.ok) throw new Error(data.error ?? "Не удалось проверить файлы генерации.");
      setGeneratorPlan(data);
    } catch (error) {
      setGeneratorError(error instanceof Error ? error.message : "Не удалось проверить файлы генерации.");
    } finally {
      setGeneratorBusy(null);
    }
  };

  const createSiteFromPlan = async () => {
    if (!generatorPlan || generatorBusy) return;
    setGeneratorBusy("create");
    setGeneratorError("");
    try {
      const response = await apiFetch("/api/daps/netbox/site/generator/create", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ previewId: generatorPlan.previewId })
      });
      const data = await response.json() as { success?: boolean; created?: { devices: number; racks: number; deviceTypes: number; manufacturer: boolean }; error?: string };
      if (!response.ok || !data.success) throw new Error(data.error ?? "Не удалось создать площадку в NetBox.");
      setGeneratorResult(`${data.created?.manufacturer ? "Создан производитель Generic. " : ""}Создано устройств: ${data.created?.devices ?? 0}, стоек: ${data.created?.racks ?? 0}, типов устройств: ${data.created?.deviceTypes ?? 0}.`);
      setGeneratorSiteCheck((current) => current ? { ...current, deviceCount: data.created?.devices ?? current.deviceCount, empty: false } : current);
      setGeneratorSiteState("occupied");
      setGeneratorConfirmOpen(false);
      setGeneratorPlan(null);
      setSpecificationFile(null);
      setFacadesFile(null);
      if (specificationInputRef.current) specificationInputRef.current.value = "";
      if (facadesInputRef.current) facadesInputRef.current.value = "";
    } catch (error) {
      setGeneratorError(error instanceof Error ? error.message : "Не удалось создать площадку в NetBox.");
    } finally {
      setGeneratorBusy(null);
    }
  };

  const clearSite = async () => {
    if (!preview || confirmValue.trim() !== preview.site.slug || clearing) return;
    setClearing(true);
    setClearError("");
    try {
      const response = await apiFetch("/api/daps/netbox/site/clear", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ siteSlug: preview.site.slug, confirmation: confirmValue.trim(), expected: preview.counts })
      });
      const data = await response.json() as { success?: boolean; deleted?: SitePreview["counts"]; error?: string };
      if (!response.ok || !data.success) {
        const partial = data.deleted ? ` Уже удалено: кабелей ${data.deleted.cables}, устройств ${data.deleted.devices}, стоек ${data.deleted.racks}.` : "";
        throw new Error(`${data.error ?? "Не удалось очистить площадку."}${partial}`);
      }
      const deleted = data.deleted ?? { cables: 0, devices: 0, racks: 0 };
      setClearNotice(`Очистка завершена: кабелей ${deleted.cables}, устройств ${deleted.devices}, стоек ${deleted.racks}.`);
      setPreview({ ...preview, counts: { cables: 0, devices: 0, racks: 0 } });
      setConfirmOpen(false);
      setConfirmValue("");
    } catch (error) {
      setClearError(error instanceof Error ? error.message : "Не удалось очистить площадку.");
    } finally {
      setClearing(false);
    }
  };

  return <section className="section-view daps-report-page">
    <div className="eyebrow"><span className="eyebrow-line" /> DAPS</div>
    <div className="section-hero daps-report-hero"><span className="section-hero-icon"><MapPin size={22} /></span><div><h1>Генератор Площадок</h1><p>Поиск и очистка данных площадки в NetBox.</p></div><button type="button" className="text-button" onClick={onBack}><ArrowLeft size={15} /> Назад</button></div>
    <form className="panel daps-daily-controls netbox-clear-controls" onSubmit={(event) => event.preventDefault()}>
      <label className="field-label" htmlFor="daps-clear-site-number"><span>Номер площадки</span>
        <input id="daps-clear-site-number" type="text" inputMode="text" value={siteNumber} onChange={(event) => setSiteNumber(event.target.value)} placeholder="Введите номер площадки" autoComplete="off" />
      </label>
      {canEdit && preview && lookupState === "found" && <button type="button" className="netbox-clear-button" onClick={() => { setConfirmValue(""); setClearError(""); setConfirmOpen(true); }}><Trash2 size={15} />Очистить площадку</button>}
      {lookupState === "loading" && <span className="netbox-lookup netbox-lookup-loading" role="status">Ищем площадку в NetBox…</span>}
      {lookupState === "missing" && <span className="netbox-lookup netbox-lookup-missing" role="status">Площадка не найдена</span>}
      {lookupState === "error" && <span className="netbox-lookup netbox-lookup-error" role="alert">{lookupError}</span>}
      {preview && lookupState === "found" && <div className="netbox-clear-summary" role="status"><strong>{preview.site.name}</strong><span>Перед очисткой будут удалены кабели: {preview.counts.cables}, устройства: {preview.counts.devices}, стойки: {preview.counts.racks}.</span></div>}
      {clearNotice && <div className="netbox-clear-feedback" role="status">{clearNotice}</div>}
      {clearError && <div className="netbox-clear-feedback netbox-clear-feedback-error" role="alert">{clearError}</div>}
    </form>
    <div className="panel site-generator-upload-panel">
      <div className="panel-heading"><div><h2>Создание площадки по файлам</h2><p>Загрузите спецификацию и фасады, чтобы подготовить устройства и стойки.</p></div></div>
      <form className="site-generator-upload-form" onSubmit={(event) => event.preventDefault()}>
        <label className="field-label" htmlFor="daps-upload-site-number"><span>Номер площадки</span>
          <input id="daps-upload-site-number" type="text" inputMode="text" value={uploadSiteNumber} disabled={!canEdit || generatorBusy !== null} onChange={(event) => { setUploadSiteNumber(event.target.value); setSpecificationFile(null); setFacadesFile(null); setGeneratorPlan(null); setGeneratorResult(""); }} placeholder="Введите номер площадки" autoComplete="off" />
        </label>
        <div className="site-generator-upload-actions" aria-describedby="site-generator-upload-note">
          <input ref={specificationInputRef} className="netbox-file-input" type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(event) => { setSpecificationFile(event.target.files?.[0] ?? null); setGeneratorPlan(null); setGeneratorError(""); setGeneratorResult(""); }} />
          <input ref={facadesInputRef} className="netbox-file-input" type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(event) => { setFacadesFile(event.target.files?.[0] ?? null); setGeneratorPlan(null); setGeneratorError(""); setGeneratorResult(""); }} />
          <button type="button" className="outline-button" disabled={!canEdit || generatorSiteState !== "found" || generatorBusy !== null} onClick={() => specificationInputRef.current?.click()}>Загрузка Спецификации</button>
          <button type="button" className="outline-button" disabled={!canEdit || generatorSiteState !== "found" || generatorBusy !== null} onClick={() => facadesInputRef.current?.click()}>Загрузка Фасадов</button>
          <button type="button" className="outline-button" disabled title="Функциональность будет добавлена позже">Загрузка Линков</button>
        </div>
        {generatorSiteState === "loading" && <span className="netbox-lookup netbox-lookup-loading" role="status">Проверяем площадку в NetBox…</span>}
        {generatorSiteState === "missing" && <span className="netbox-lookup netbox-lookup-missing" role="status">Площадка не найдена в NetBox</span>}
        {generatorSiteState === "occupied" && <span className="netbox-lookup netbox-lookup-error" role="alert">На площадке уже есть устройства ({generatorSiteCheck?.deviceCount ?? 0}). Для генерации нужна пустая площадка.</span>}
        {generatorSiteState === "error" && <span className="netbox-lookup netbox-lookup-error" role="alert">{generatorError}</span>}
        {generatorSiteState === "found" && generatorSiteCheck && <span className="netbox-lookup netbox-lookup-found" role="status">Площадка {generatorSiteCheck.site.name} найдена, устройств нет.</span>}
        {(specificationFile || facadesFile) && <div className="site-generator-file-list" role="status"><span>Спецификация: {specificationFile?.name ?? "не выбрана"}</span><span>Фасады: {facadesFile?.name ?? "не выбраны"}</span></div>}
        {generatorSiteState === "found" && specificationFile && facadesFile && <button type="button" className="btn-primary site-generator-preview-button" disabled={generatorBusy !== null} onClick={() => void previewSiteGeneration()}>{generatorBusy === "preview" ? "Проверяем файлы…" : "Проверить файлы"}</button>}
        {generatorPlan && <div className="site-generator-plan" role="status">
          <strong>План готов для площадки {generatorPlan.site.name}</strong>
          <span>Будут созданы и размещены: {generatorPlan.counts.devices} устройств и {generatorPlan.counts.racks} стоек.</span>
          {generatorPlan.counts.manufacturerToCreate && <span>В NetBox пока нет производителя Generic — он будет создан.</span>}
          {generatorPlan.counts.deviceTypesToCreate > 0 && <span>Также будут созданы типы устройств под производителем Generic: {generatorPlan.deviceTypesToCreate.map((type) => `${type.model} (${type.height}U)`).join(", ")}.</span>}
          {generatorPlan.counts.ignoredSpecificationItems > 0 && <span>Строки спецификации без параметров питания пропущены: {generatorPlan.ignoredItems.map((item) => `${item.name} (${item.quantity})`).join(", ")}.</span>}
          {generatorPlan.counts.chassisOnlyDevices > 0 && <span>Дополнительно будут созданы ODF из листа Chassis: {generatorPlan.counts.chassisOnlyDevices}.</span>}
          {generatorPlan.roomsWithoutLocation.length > 0 && <span className="site-generator-plan-warning">В NetBox не найдены помещения: {generatorPlan.roomsWithoutLocation.join(", ")}. Стойки будут созданы без привязки к помещению.</span>}
          <button type="button" className="netbox-clear-button" disabled={generatorBusy !== null} onClick={() => setGeneratorConfirmOpen(true)}>Создать объекты в NetBox</button>
        </div>}
        {generatorBusy === "create" && <span className="netbox-lookup netbox-lookup-loading" role="status">Создаём типы, стойки и устройства в NetBox…</span>}
        {generatorError && generatorSiteState !== "error" && <div className="netbox-clear-feedback netbox-clear-feedback-error" role="alert">{generatorError}</div>}
        {generatorResult && <div className="netbox-clear-feedback" role="status">{generatorResult}</div>}
        <p id="site-generator-upload-note" className="site-generator-upload-note">Проверка блокирует создание, если площадка уже содержит устройства. «Загрузка Линков» пока недоступна.</p>
      </form>
    </div>
    {generatorConfirmOpen && generatorPlan && <div className="modal-overlay" role="dialog" aria-modal="true" aria-labelledby="site-generator-confirm-title">
      <div className="modal-dialog netbox-clear-dialog">
        <div className="modal-heading"><span className="modal-icon"><MapPin size={17} /></span><div><h2 id="site-generator-confirm-title">Создать объекты площадки?</h2><p>{generatorPlan.site.name} · {generatorPlan.site.slug}</p></div></div>
        <div className="modal-body">
          <p>В NetBox будут созданы {generatorPlan.counts.devices} устройств и {generatorPlan.counts.racks} стоек. Устройства будут размещены по листу Chassis.</p>
          {generatorPlan.counts.manufacturerToCreate && <p>Также будет создан производитель Generic, так как его пока нет в NetBox.</p>}
          {generatorPlan.counts.deviceTypesToCreate > 0 && <p>Новые типы под производителем Generic: {generatorPlan.deviceTypesToCreate.map((type) => `${type.model} (${type.height}U)`).join(", ")}.</p>}
          <p className="netbox-clear-warning">Перед созданием площадка будет проверена повторно. Если на ней появятся устройства, операция отменится.</p>
          {generatorError && <p className="modal-error" role="alert">{generatorError}</p>}
        </div>
        <div className="modal-actions"><button type="button" className="text-button" onClick={() => setGeneratorConfirmOpen(false)} disabled={generatorBusy === "create"}>Отмена</button><button type="button" className="netbox-clear-button" onClick={() => void createSiteFromPlan()} disabled={generatorBusy === "create"}>{generatorBusy === "create" ? "Создаём…" : "Подтвердить создание"}</button></div>
      </div>
    </div>}
    {confirmOpen && preview && <div className="modal-overlay" role="dialog" aria-modal="true" aria-labelledby="netbox-clear-title">
      <div className="modal-dialog netbox-clear-dialog">
        <div className="modal-heading"><span className="modal-icon netbox-clear-modal-icon"><Trash2 size={17} /></span><div><h2 id="netbox-clear-title">Очистить площадку?</h2><p>{preview.site.name} · {preview.site.slug}</p></div></div>
        <div className="modal-body">
          <p className="netbox-clear-warning">Будут удалены все кабели, устройства и стойки этой площадки в NetBox. Это действие нельзя отменить.</p>
          <ul className="netbox-clear-counts"><li>Кабели: <strong>{preview.counts.cables}</strong></li><li>Устройства: <strong>{preview.counts.devices}</strong></li><li>Стойки: <strong>{preview.counts.racks}</strong></li></ul>
          <label className="modal-field"><span>Для подтверждения введите номер площадки: {preview.site.slug}</span><input value={confirmValue} onChange={(event) => setConfirmValue(event.target.value)} autoComplete="off" autoFocus /></label>
          {clearError && <p className="modal-error" role="alert">{clearError}</p>}
        </div>
        <div className="modal-actions"><button type="button" className="text-button" onClick={() => { setConfirmOpen(false); setConfirmValue(""); }} disabled={clearing}>Отмена</button><button type="button" className="netbox-clear-button" onClick={() => void clearSite()} disabled={clearing || confirmValue.trim() !== preview.site.slug}><Trash2 size={15} />{clearing ? "Очищаем…" : "Удалить объекты площадки"}</button></div>
      </div>
    </div>}
  </section>;
}

function NetboxPage({ onBack }: { onBack: () => void }) {
  type NetboxSaveState = "idle" | "dirty" | "saving" | "saved" | "error" | "duplicate" | "cleanup-warning";
  type NetboxInterfaceRow = { id: string; deviceId: number; interfaceId: number; role: string; port: string; host: string; savedPort: string; savedHost: string; bypassHost: string; bypassPort: string; tspuId: string; linkUpdatedAt: string | null; behindDevice: string; behindPort: string; linkCapacity: string; hostSaveState: NetboxSaveState; portSaveState: NetboxSaveState; hostSaveMessage?: string; portSaveMessage?: string; hostChanged: boolean; portChanged: boolean; needsOsCable?: boolean };
  const [siteNumber, setSiteNumber] = useState("");
  const [searchedSiteNumber, setSearchedSiteNumber] = useState<string | null>(null);
  const [lookup, setLookup] = useState<{ state: "idle" | "loading" | "found" | "missing" | "error"; message?: string }>({ state: "idle" });
  const [netboxProgress, setNetboxProgress] = useState<{ phase: string; percent: number } | null>(null);
  const [netboxInterfaces, setNetboxInterfaces] = useState<NetboxInterfaceRow[]>([]);
  const [netboxExporting, setNetboxExporting] = useState(false);
  const [netboxExportError, setNetboxExportError] = useState("");
  const [netboxImporting, setNetboxImporting] = useState(false);
  const [netboxImportMessage, setNetboxImportMessage] = useState("");
  const [netboxImportError, setNetboxImportError] = useState("");
  const [showNetboxExtraFields, setShowNetboxExtraFields] = useState(false);
  const netboxImportFileRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (searchedSiteNumber === null) return;
    const controller = new AbortController();
    const progressId = `nb_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    setLookup({ state: "loading" });
    setNetboxProgress({ phase: "Подключаемся к NetBox…", percent: 2 });
    setNetboxInterfaces([]);
    const pollProgress = async () => {
      try {
        const progressResponse = await apiFetch(`/api/daps/netbox/site/progress?progressId=${encodeURIComponent(progressId)}`, { signal: controller.signal });
        if (!progressResponse.ok) return;
        const progress = await progressResponse.json() as { phase: string; percent: number; interfaces?: NetboxInterfaceRow[] };
        setNetboxProgress({ phase: progress.phase, percent: progress.percent });
        if (progress.interfaces) setNetboxInterfaces(progress.interfaces.map((item) => ({ ...item, savedHost: item.host, savedPort: item.port, hostSaveState: "idle", portSaveState: "idle", hostChanged: false, portChanged: false })));
      } catch { /* The main lookup request reports errors. */ }
    };
    const progressTimer = window.setInterval(() => void pollProgress(), 700);
    apiFetch(`/api/daps/netbox/site?slug=${encodeURIComponent(searchedSiteNumber)}&progressId=${encodeURIComponent(progressId)}`, { signal: controller.signal })
      .then(async (response) => {
        const data = await response.json() as {
          found?: boolean;
          interfaces?: { id: string; deviceId: number; interfaceId: number; role: string; port: string; host: string; bypassHost: string; bypassPort: string; tspuId: string; linkUpdatedAt: string | null; behindDevice: string; behindPort: string; linkCapacity: string; needsOsCable?: boolean }[];
          error?: string;
        };
        if (!response.ok) throw new Error(data.error ?? "Не удалось проверить площадку в NetBox.");
        setNetboxInterfaces((data.interfaces ?? []).map((item) => ({ ...item, savedHost: item.host, savedPort: item.port, hostSaveState: "idle", portSaveState: "idle", hostChanged: false, portChanged: false })));
        setLookup({ state: data.found ? "found" : "missing" });
        setNetboxProgress({ phase: data.found ? `Готово: ${(data.interfaces ?? []).length} ссылок` : "Площадка не найдена", percent: 100 });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setLookup({ state: "error", message: error instanceof Error ? error.message : "Не удалось проверить площадку в NetBox." });
      }).finally(() => window.clearInterval(progressTimer));
    return () => {
      controller.abort();
      window.clearInterval(progressTimer);
    };
  }, [searchedSiteNumber]);
  const handleSiteNumberChange = (value: string) => {
    setSiteNumber(value);
    setSearchedSiteNumber(null);
    setLookup({ state: "idle" });
    setNetboxInterfaces([]);
    setNetboxImportMessage("");
    setNetboxImportError("");
    setNetboxExportError("");
  };
  const saveNetboxValue = async (row: NetboxInterfaceRow, field: "host" | "port"): Promise<boolean> => {
    const value = row[field].trim();
    const savedValue = field === "host" ? row.savedHost : row.savedPort;
    if (value === savedValue) return true;
    const statusField = field === "host" ? "hostSaveState" : "portSaveState";
    const messageField = field === "host" ? "hostSaveMessage" : "portSaveMessage";
    const rowMatches = (item: NetboxInterfaceRow) => item.id === row.id;
    setNetboxInterfaces((rows) => rows.map((item) => rowMatches(item) ? { ...item, [statusField]: "saving" } : item));
    let duplicateMessage = "Дубликат";
    try {
      const response = await apiFetch("/api/daps/netbox/interface", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ siteSlug: searchedSiteNumber, sourceDeviceId: row.deviceId, sourceInterfaceId: row.interfaceId, hostName: field === "host" ? value : row.host.trim(), portName: field === "port" ? value : row.port.trim() })
      });
      const data = await response.json() as { saved?: boolean; deviceId?: number; interfaceId?: number; host?: string; port?: string; linkUpdatedAt?: string; cleanupWarning?: string; code?: string; duplicateDeviceId?: number; duplicateInterfaceId?: number; error?: string };
      if (!response.ok || !data.saved) {
        if (data.code === "DUPLICATE_LINK") {
          const duplicate = netboxInterfaces.find((item) => item.deviceId === data.duplicateDeviceId && item.interfaceId === data.duplicateInterfaceId);
          if (duplicate?.bypassHost && duplicate.bypassPort) duplicateMessage = `Дубликат порта на ${duplicate.bypassHost}, ${duplicate.bypassPort}`;
          throw new Error("DUPLICATE_LINK");
        }
        throw new Error(data.error ?? "Не удалось сохранить изменение в NetBox.");
      }
      setNetboxInterfaces((rows) => rows.map((item) => rowMatches(item) ? {
        ...item,
        id: `${data.deviceId ?? item.deviceId}-${data.interfaceId ?? item.interfaceId}-${item.id.split("-").at(-1) ?? "0"}`,
        deviceId: data.deviceId ?? item.deviceId,
        interfaceId: data.interfaceId ?? item.interfaceId,
        host: data.host ?? item.host,
        port: data.port ?? item.port,
        savedHost: data.host ?? item.host,
        savedPort: data.port ?? item.port,
        linkUpdatedAt: data.linkUpdatedAt ?? item.linkUpdatedAt,
        hostChanged: (data.host ?? item.host) !== item.savedHost,
        portChanged: (data.port ?? item.port) !== item.savedPort,
        hostSaveMessage: field === "host" ? data.cleanupWarning : undefined,
        portSaveMessage: field === "port" ? data.cleanupWarning : undefined,
        hostSaveState: field === "host" && data.cleanupWarning ? "cleanup-warning" : "saved",
        portSaveState: field === "port" && data.cleanupWarning ? "cleanup-warning" : "saved"
      } : item));
      return true;
    } catch (error) {
      const isDuplicate = error instanceof Error && error.message === "DUPLICATE_LINK";
      setNetboxInterfaces((rows) => rows.map((item) => rowMatches(item) ? { ...item, [statusField]: isDuplicate ? "duplicate" : "error", [messageField]: isDuplicate ? duplicateMessage : undefined } : item));
      if (isDuplicate) setLookup((current) => current.state === "found" ? current : { state: "found" });
      else setLookup({ state: "error", message: error instanceof Error ? error.message : "Не удалось сохранить изменение в NetBox." });
      return false;
    }
  };
  const saveStateLabel = (state: NetboxSaveState, message?: string) => state === "saving" ? "Сохранение в NetBox…" : state === "saved" ? "Сохранено" : state === "cleanup-warning" ? message ?? "Данные сохранены, но старые записи не удалось удалить" : state === "duplicate" ? message ?? "Дубликат" : state === "error" ? "Не сохранено — измените поле и повторите" : state === "dirty" ? "Изменение не сохранено" : "";
  const exportNetboxXlsx = async () => {
    if (!searchedSiteNumber || netboxInterfaces.length === 0 || netboxExporting) return;
    setNetboxExporting(true);
    setNetboxExportError("");
    try {
      const exportedTspuIds = new Set<string>();
      const response = await apiFetch("/api/daps/netbox/site.xlsx", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          siteSlug: searchedSiteNumber,
          rows: netboxInterfaces.map(({ tspuId, host, port, bypassHost, bypassPort, linkUpdatedAt, behindDevice, behindPort, linkCapacity }) => {
            const displayTspuId = tspuId && exportedTspuIds.has(tspuId) ? "" : tspuId;
            if (tspuId) exportedTspuIds.add(tspuId);
            return {
              tspuId: displayTspuId, host, port, linkUpdatedAt: linkUpdatedAt ?? "", bypassHost, bypassPort,
              ...(showNetboxExtraFields ? { behindDevice, behindPort, linkCapacity } : {})
            };
          })
        })
      });
      if (!response.ok) {
        const data = await response.json() as { error?: string };
        throw new Error(data.error ?? "Не удалось скачать таблицу XLSX.");
      }
      const file = await response.blob();
      const url = URL.createObjectURL(file);
      const link = document.createElement("a");
      link.href = url;
      link.download = `netbox-links-${searchedSiteNumber.replace(/[^a-zA-Z0-9_-]/g, "_")}.xlsx`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      setNetboxExportError(error instanceof Error ? error.message : "Не удалось скачать таблицу XLSX.");
    } finally {
      setNetboxExporting(false);
    }
  };
  const downloadNetboxTxt = () => {
    if (!searchedSiteNumber || netboxInterfaces.length === 0) return;
    const lines: string[] = [];
    let previousLinkKey: string | null = null;
    for (const row of netboxInterfaces) {
      const portPair = row.bypassPort.replace(/\/[12]$/, "");
      const linkKey = row.tspuId ? `tspu:${row.tspuId}` : `bypass:${row.bypassHost}:${portPair}`;
      if (previousLinkKey !== null && linkKey !== previousLinkKey) lines.push("");
      lines.push(`${row.host} ${row.port} --> ${row.bypassHost} ${row.bypassPort}`);
      previousLinkKey = linkKey;
    }
    const file = new Blob([`\uFEFF${lines.join("\r\n")}`], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(file);
    const link = document.createElement("a");
    link.href = url;
    link.download = `netbox-links-${searchedSiteNumber.replace(/[^a-zA-Z0-9_-]/g, "_")}.txt`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const importNetboxXlsx = async (file: File) => {
    if (!searchedSiteNumber || netboxImporting) return;
    setNetboxImporting(true);
    setNetboxImportError("");
    setNetboxImportMessage("Читаем XLSX…");
    try {
      const form = new FormData();
      form.append("file", file);
      const response = await apiFetch("/api/daps/netbox/site.xlsx/parse", { method: "POST", body: form });
      const data = await response.json() as { rows?: { rowNumber: number; host: string; port: string; bypassHost: string; bypassPort: string }[]; error?: string };
      if (!response.ok) throw new Error(data.error ?? "Не удалось прочитать XLSX.");
      const normalize = (value: string) => value.normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase("ru");
      const pairKey = (host: string, port: string) => `${normalize(host)}\u0000${normalize(port)}`;
      const byBypass = new Map<string, NetboxInterfaceRow[]>();
      for (const row of netboxInterfaces) {
        if (row.needsOsCable) continue;
        const key = pairKey(row.bypassHost, row.bypassPort);
        byBypass.set(key, [...(byBypass.get(key) ?? []), row]);
      }
      const rows = data.rows ?? [];
      const seen = new Set<string>();
      let changed = 0;
      let unchanged = 0;
      let skipped = 0;
      let failed = 0;
      const skippedLines: number[] = [];
      for (let index = 0; index < rows.length; index += 1) {
        const uploaded = rows[index];
        setNetboxImportMessage(`Применяем строки ${index + 1} из ${rows.length}…`);
        const key = pairKey(uploaded.bypassHost, uploaded.bypassPort);
        const matches = byBypass.get(key) ?? [];
        if (seen.has(key) || matches.length !== 1) {
          skipped += 1;
          skippedLines.push(uploaded.rowNumber);
          continue;
        }
        seen.add(key);
        const current = matches[0];
        const nextHost = uploaded.host.trim();
        const nextPort = uploaded.port.trim();
        const hostChanged = nextHost !== current.host.trim();
        const portChanged = nextPort !== current.port.trim();
        if (!hostChanged && !portChanged) {
          unchanged += 1;
          continue;
        }
        const updated = { ...current, host: nextHost, port: nextPort,
          hostSaveState: hostChanged ? "dirty" as const : current.hostSaveState,
          portSaveState: portChanged ? "dirty" as const : current.portSaveState };
        setNetboxInterfaces((currentRows) => currentRows.map((item) => item.id === current.id ? updated : item));
        const saved = await saveNetboxValue(updated, hostChanged ? "host" : "port");
        if (saved) changed += 1;
        else failed += 1;
      }
      const skippedDetail = skippedLines.length ? ` Строки без однозначной пары Байпаса: ${skippedLines.slice(0, 10).join(", ")}${skippedLines.length > 10 ? "…" : ""}.` : "";
      setNetboxImportMessage(`Готово: изменено ${changed}, без изменений ${unchanged}, не сопоставлено ${skipped}, ошибок сохранения ${failed}.${skippedDetail}`);
    } catch (error) {
      setNetboxImportError(error instanceof Error ? error.message : "Не удалось загрузить XLSX.");
      setNetboxImportMessage("");
    } finally {
      setNetboxImporting(false);
      if (netboxImportFileRef.current) netboxImportFileRef.current.value = "";
    }
  };
  const displayedTspuIds = new Set<string>();
  return <section className="section-view daps-report-page">
    <div className="eyebrow"><span className="eyebrow-line" /> DAPS · NETBOX</div>
    <div className="section-hero daps-report-hero"><span className="section-hero-icon"><Network size={22} /></span><div><h1>Netbox</h1><p>Порты ОС и байпаса по площадке.</p></div><button type="button" className="text-button" onClick={onBack}><ArrowLeft size={15} /> Назад</button></div>
    <form className="panel daps-daily-controls netbox-controls" onSubmit={(event) => { event.preventDefault(); if (siteNumber.trim()) setSearchedSiteNumber(siteNumber.trim()); }}>
      <label className="field-label" htmlFor="netbox-site-number"><span>Номер площадки</span>
        <input id="netbox-site-number" type="text" inputMode="text" value={siteNumber} onChange={(event) => handleSiteNumberChange(event.target.value)} placeholder="Введите номер площадки" />
      </label>
      <button type="submit" className="btn-primary" disabled={!siteNumber.trim() || lookup.state === "loading"}><Search size={15} /> Поиск</button>
      {lookup.state === "loading" && <span className="netbox-lookup netbox-lookup-loading" role="status">Поиск в NetBox…</span>}
      {lookup.state === "found" && <span className="netbox-lookup netbox-lookup-found" role="status">Площадка найдена</span>}
      {lookup.state === "missing" && <span className="netbox-lookup netbox-lookup-missing" role="status">Площадка не найдена</span>}
      {lookup.state === "error" && <span className="netbox-lookup netbox-lookup-error" role="alert">{lookup.message}</span>}
      {searchedSiteNumber !== null && netboxInterfaces.length > 0 && <>
        <input ref={netboxImportFileRef} className="netbox-file-input" type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(event) => { const file = event.target.files?.[0]; if (file) void importNetboxXlsx(file); }} />
        <div className="netbox-file-actions">
          <div className="netbox-upload-actions">
          <button type="button" className="outline-button" disabled={netboxImporting || lookup.state !== "found"} onClick={() => netboxImportFileRef.current?.click()}><FileSpreadsheet size={15} />{netboxImporting ? "Загрузка…" : "Загрузить XLSX"}</button>
          <button type="button" className="outline-button" aria-expanded={showNetboxExtraFields} aria-controls="netbox-links-table" onClick={() => setShowNetboxExtraFields((shown) => !shown)}>{showNetboxExtraFields ? "Скрыть доп. поля" : "Показать доп. поля"}</button>
          </div>
          <div className="netbox-download-actions">
            <button type="button" className="outline-button" disabled={netboxExporting || netboxImporting || lookup.state !== "found"} onClick={() => void exportNetboxXlsx()}><FileSpreadsheet size={15} />{netboxExporting ? "Формируем XLSX…" : "Скачать XLSX"}</button>
            <button type="button" className="outline-button" disabled={netboxExporting || netboxImporting || lookup.state !== "found"} onClick={downloadNetboxTxt}><ScrollText size={15} />Скачать TXT</button>
          </div>
        </div>
      </>}
      {netboxExportError && <span className="netbox-lookup netbox-lookup-error" role="alert">{netboxExportError}</span>}
      {netboxImportMessage && <span className="netbox-lookup" role="status">{netboxImportMessage}</span>}
      {netboxImportError && <span className="netbox-lookup netbox-lookup-error" role="alert">{netboxImportError}</span>}
    </form>
    {searchedSiteNumber !== null && <section className="panel daps-daily-table-panel">
      <div className="panel-heading"><div><h2>Порты и хосты</h2><p>Площадка {searchedSiteNumber}. Изменения сохраняются в NetBox после выхода из поля.</p></div></div>
      {lookup.state === "loading" && netboxProgress && <div className="netbox-progress" role="status" aria-live="polite"><div className="netbox-progress-copy"><span>{netboxProgress.phase}</span><span>{netboxProgress.percent}%</span></div><div className="netbox-progress-track"><span style={{ transform: `scaleX(${netboxProgress.percent / 100})` }} /></div></div>}
      <div className="daps-daily-table-wrap"><table id="netbox-links-table" className="daps-daily-table netbox-table"><thead><tr><th>№</th><th>Дата изменения линка</th><th>Хост ОС</th><th>Порт ОС</th><th>Хост Байпаса</th><th>Порт Байпаса</th>{showNetboxExtraFields && <><th>Устройство за байпасом</th><th>Порт устройства</th><th>Линк</th></>}</tr></thead><tbody>
        {netboxInterfaces.map((item, index) => {
          const displayTspuId = item.tspuId && displayedTspuIds.has(item.tspuId) ? "" : item.tspuId || "—";
          if (item.tspuId) displayedTspuIds.add(item.tspuId);
          return <tr key={item.id}>
          <td>{displayTspuId}</td>
          <td className="netbox-link-updated-cell">{item.linkUpdatedAt && Number.isFinite(new Date(item.linkUpdatedAt).getTime()) ? new Date(item.linkUpdatedAt).toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—"}</td>
          <td className={item.hostChanged ? "netbox-import-changed-cell" : undefined}>{item.needsOsCable ? <span className="netbox-missing-os">Требуется создать кабель в NetBox</span> : <><input className="netbox-edit-input netbox-edit-host" type="text" aria-label={`Хост ОС, строка ${index + 1}`} value={item.host} disabled={netboxImporting || item.hostSaveState === "saving" || item.portSaveState === "saving"} onChange={(event) => setNetboxInterfaces((rows) => rows.map((row) => row.id === item.id ? { ...row, host: event.target.value, hostSaveState: event.target.value === row.savedHost ? "idle" : "dirty", hostSaveMessage: undefined } : row))} onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} onBlur={() => void saveNetboxValue(item, "host")} /><span className={`netbox-save-note ${item.hostSaveState === "error" || item.hostSaveState === "duplicate" ? "netbox-save-error" : item.hostSaveState === "cleanup-warning" ? "netbox-save-warning" : ""}`} role="status">{saveStateLabel(item.hostSaveState, item.hostSaveMessage)}</span></>}</td>
          <td className={item.portChanged ? "netbox-import-changed-cell" : undefined}>{item.needsOsCable ? <span className="netbox-missing-os">Требуется создать кабель в NetBox</span> : <><input className="netbox-edit-input netbox-edit-port" type="text" aria-label={`Порт ОС, строка ${index + 1}`} value={item.port} disabled={netboxImporting || item.portSaveState === "saving"} onChange={(event) => setNetboxInterfaces((rows) => rows.map((row) => row.id === item.id ? { ...row, port: event.target.value, portSaveState: event.target.value === row.savedPort ? "idle" : "dirty", portSaveMessage: undefined } : row))} onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} onBlur={() => void saveNetboxValue(item, "port")} /><span className={`netbox-save-note ${item.portSaveState === "error" || item.portSaveState === "duplicate" ? "netbox-save-error" : item.portSaveState === "cleanup-warning" ? "netbox-save-warning" : ""}`} role="status">{saveStateLabel(item.portSaveState, item.portSaveMessage)}</span></>}</td>
          <td><span className="netbox-cell-main">{item.bypassHost || "—"}</span></td>
          <td><span className="netbox-cell-main">{item.bypassPort || "—"}</span></td>
          {showNetboxExtraFields && <>
            <td><span className="netbox-cell-main">{item.behindDevice || "—"}</span></td>
            <td><span className="netbox-cell-main">{item.behindPort || "—"}</span></td>
            <td><span className="netbox-cell-main">{item.linkCapacity || "—"}</span></td>
          </>}
        </tr>;
        })}
        {lookup.state === "found" && netboxInterfaces.length === 0 && <tr><td className="netbox-empty-row" colSpan={showNetboxExtraFields ? 9 : 6}>Не найдены порты ОС, связанные с байпасом.</td></tr>}
      </tbody></table></div>
    </section>}
  </section>;
}

function Overview({
  onNavigate,
  health,
  sites,
  siteLoadState,
  siteError,
  sitePaused,
  avrSites,
  avrLoadState,
  avrError,
  avrPaused
}: {
  onNavigate: (section: Section) => void;
  health: Health;
  sites: PlannedSite[];
  siteLoadState: SiteLoadState;
  siteError: string;
  sitePaused: boolean;
  avrSites: AvrSitesList | null;
  avrLoadState: SiteLoadState;
  avrError: string;
  avrPaused: boolean;
}) {
  const [workTypeStatistics, setWorkTypeStatistics] = useState<WorkTypeStatistic | null>(null);
  const [workTypeStatisticsError, setWorkTypeStatisticsError] = useState("");
  const [selectedEngineer, setSelectedEngineer] = useState<AvrSitesList["engineerAssignments"][number] | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    apiFetch("/api/history/work-types", { signal: controller.signal })
      .then(async (response) => {
        const data = await response.json() as WorkTypeStatistic & { error?: string };
        if (!response.ok) throw new Error(data.error ?? "Не удалось загрузить статистику видов работ.");
        setWorkTypeStatistics(data);
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setWorkTypeStatisticsError(error instanceof Error ? error.message : "Не удалось загрузить статистику видов работ.");
        }
      });
    return () => controller.abort();
  }, []);

  const avrCountFoot =
    avrLoadState === "loading" ? "Загрузка списка из YouGile"
      : avrLoadState === "error" ? "Не удалось загрузить данные"
        : avrSites && avrSites.columns.length === 0 ? "Столбцы АВР не добавлены"
          : "Активные задачи в столбцах АВР";

  return (
    <>
      <section className="welcome-row">
        <div>
          <div className="eyebrow"><span className="eyebrow-line" /> РАБОЧЕЕ ПРОСТРАНСТВО</div>
          <h1>Управление YouGile <span className="wave">✳</span></h1>
          <p className="welcome-subtitle">Управляйте назначениями инженеров и проверяйте данные в одном месте.</p>
        </div>
        <button className="outline-button" onClick={() => onNavigate("История")}><Clock3 size={16} /> История операций</button>
      </section>

      {health === "error" && (
        <div className="setup-notice">
          <span className="notice-icon"><Activity size={18} /></span>
          <div><strong>Backend пока не подключён</strong><p>Структура сайта готова. После настройки API здесь появятся актуальные статусы операций и данные YouGile.</p></div>
          <span className="notice-tag">НАСТРОЙКА</span>
        </div>
      )}

      <ActiveOperationsPanel onNavigate={onNavigate} />
      <CompletedOperationsPanel />

      <section className="stats-grid" aria-label="Сводка">
        <StatCard
          title="Площадки в АВР"
          value={avrLoadState === "ready" && avrSites ? avrSites.total.toLocaleString("ru-RU") : "—"}
          foot={avrCountFoot}
          icon={Columns3}
          tone="violet"
          onClick={() => onNavigate("Площадки АВР")}
        />
        <StatCard
          title="Площадки в фильтрации"
          value={siteLoadState === "ready" ? sites.length.toLocaleString("ru-RU") : "—"}
          foot={siteLoadState === "ready" ? "Активные задачи в колонке фильтрации" : siteLoadState === "error" ? "Не удалось загрузить данные" : "Загрузка списка из YouGile"}
          icon={LayoutDashboard}
          tone="blue"
          onClick={() => onNavigate("Площадки")}
        />
        <WorkTypeStatsCard
          statistics={workTypeStatistics}
          error={workTypeStatisticsError}
          onClick={() => onNavigate("История")}
        />
      </section>

      <section className="panel engineer-assignments-panel" aria-label="Инженеры и назначенные площадки">
        <div className="panel-heading">
          <div>
            <h2>Статистика по назначенным работам</h2>
            {avrLoadState === "ready" && avrSites?.updatedAt && (
              <p>Данные собраны <time dateTime={avrSites.updatedAt}>
                {new Date(avrSites.updatedAt).toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "short" })}
              </time></p>
            )}
          </div>
        </div>
        {avrLoadState === "loading" ? <div className="sites-message">Загружаем данные…</div>
          : avrLoadState === "error" ? <div className="sites-message sites-message-error">{avrError}</div>
            : !avrSites?.engineerAssignments.length ? <div className="sites-message">Нет инженеров с назначенными площадками.</div>
              : <div className="engineer-assignments-list">
                <div className="engineer-assignments-row engineer-assignments-header"><span>ФИО</span><span>Количество площадок</span></div>
                {avrSites.engineerAssignments.map((engineer) => <div className="engineer-assignments-row" key={engineer.userId}><span>{engineer.name}</span><button className="engineer-sites-count" type="button" onClick={() => setSelectedEngineer(engineer)} aria-label={`Показать площадки инженера ${engineer.name}`}>{engineer.siteCount.toLocaleString("ru-RU")}</button></div>)}
              </div>}
      </section>

      {selectedEngineer && <div className="modal-overlay" role="dialog" aria-modal="true" aria-labelledby="engineer-sites-title" onMouseDown={(event) => { if (event.target === event.currentTarget) setSelectedEngineer(null); }}>
        <div className="modal-dialog engineer-sites-dialog">
          <div className="modal-heading"><div><h2 id="engineer-sites-title">Назначенные площадки</h2><p>{selectedEngineer.name} · {countRu(selectedEngineer.siteCount, siteForms)}</p></div><button className="text-button" type="button" onClick={() => setSelectedEngineer(null)}>Закрыть</button></div>
          <div className="engineer-sites-list">
            {selectedEngineer.sites.map((site, index) => <div className="engineer-sites-row" key={`${site.source}-${site.columnName ?? ""}-${site.siteNumber}-${site.title}-${index}`}>
              <span className="site-number">{site.siteNumber || "—"}</span>
              <span className="engineer-site-title" title={site.title}>{site.title}<small>{site.source}{site.columnName ? ` · ${site.columnName}` : ""}</small></span>
            </div>)}
          </div>
        </div>
      </div>}

      <section className="section-heading">
        <div><h2>Что хотите сделать?</h2><p>Выберите операцию — сначала покажем план изменений.</p></div>
        <span className="secure-label"><ShieldCheck size={15} /> Подтверждение перед записью</span>
      </section>

      <section className="actions-grid">
        {actions.map((action) => {
          const Icon = action.icon;
          return (
            <button className="action-card" key={action.number} onClick={() => onNavigate(action.section)}>
              <div className="action-card-top"><span className={`action-icon ${action.tone}`}><Icon size={19} /></span><span className="action-number">{action.number}</span></div>
              <h3>{action.title}</h3>
              <p>{action.description}</p>
              <span className="action-link">Открыть сценарий <ArrowRight size={15} /></span>
            </button>
          );
        })}
      </section>

      <section className="section-heading">
        <div><h2>Инструменты</h2><p>Таблица работ, аудит загрузок, журнал операций и шаблоны комментариев.</p></div>
      </section>

      <section className="actions-grid overview-tools-grid" aria-label="Инструменты управления работами">
        <button className="action-card" type="button" onClick={() => onNavigate("Таблица работ (Р7)")}>
          <div className="action-card-top"><span className="action-icon green"><FileSpreadsheet size={19} /></span></div>
          <h3>Таблица работ (Р7)</h3>
          <p>Просматривайте рабочую таблицу в Р7-Офис.</p>
          <span className="action-link">Открыть таблицу <ArrowRight size={15} /></span>
        </button>
        <button className="action-card" onClick={() => onNavigate("Аудит")}>
          <div className="action-card-top"><span className="action-icon violet"><ClipboardCheck size={19} /></span></div>
          <h3>Аудит</h3>
          <p>Просматривайте загруженные XLSX-файлы и проверяйте строки импорта.</p>
          <span className="action-link">Открыть аудит <ArrowRight size={15} /></span>
        </button>
        <button className="action-card" onClick={() => onNavigate("История")}>
          <div className="action-card-top"><span className="action-icon blue"><History size={19} /></span></div>
          <h3>История</h3>
          <p>Смотрите завершённые операции и статистику назначений.</p>
          <span className="action-link">Открыть историю <ArrowRight size={15} /></span>
        </button>
        <button className="action-card" onClick={() => onNavigate("Настройки")}>
          <div className="action-card-top"><span className="action-icon orange"><Settings2 size={19} /></span></div>
          <h3>Настройки</h3>
          <p>Создавайте и редактируйте шаблоны комментариев.</p>
          <span className="action-link">Открыть настройки <ArrowRight size={15} /></span>
        </button>
      </section>

      <section className="bottom-grid">
        <div className="panel activity-panel planned-sites-preview">
          <div className="panel-heading"><div><h2>Площадки в фильтрации</h2><p>{sitePaused ? sitesPausedText : siteLoadState === "ready" ? `${countRu(sites.length, taskForms)} из YouGile` : "Актуальный список из YouGile"}</p></div><button className="text-button" onClick={() => onNavigate("Площадки")}>Все площадки <ArrowRight size={14} /></button></div>
          {sitePaused && sites.length === 0 ? (
            <SitesPausedNote />
          ) : siteLoadState === "loading" ? (
            <div className="sites-message">Загружаем список площадок…</div>
          ) : siteLoadState === "error" ? (
            <div className="sites-message sites-message-error">{siteError}</div>
          ) : sites.length === 0 ? (
            <div className="sites-message">В колонке плана пока нет площадок.</div>
          ) : (
            <div className="preview-list">
              {sites.slice(0, 5).map((site) => <SiteRow key={site.taskId} site={site} />)}
            </div>
          )}
        </div>
        <div className="panel activity-panel avr-sites-preview">
          <div className="panel-heading"><div><h2>Площадки в АВР</h2><p>{avrPaused ? sitesPausedText : avrLoadState === "ready" ? `${countRu(avrSites?.total ?? 0, taskForms)} из YouGile` : "Актуальный список из YouGile"}</p></div><button className="text-button" onClick={() => onNavigate("Площадки АВР")}>Все площадки <ArrowRight size={14} /></button></div>
          {avrPaused && (!avrSites || avrSites.items.length === 0) ? (
            <SitesPausedNote />
          ) : avrLoadState === "loading" ? (
            <div className="sites-message">Загружаем список площадок…</div>
          ) : avrLoadState === "error" ? (
            <div className="sites-message sites-message-error">{avrError}</div>
          ) : avrSites && avrSites.columns.length === 0 ? (
            <div className="sites-message">Столбцы АВР не добавлены в конфигурации портала.</div>
          ) : !avrSites || avrSites.items.length === 0 ? (
            <div className="sites-message">В столбцах АВР пока нет площадок.</div>
          ) : (
            <div className="preview-list">
              {avrSites.items.slice(0, 5).map((site) => (
                <SiteRow key={site.taskId} site={site} columnName={site.columnName} />
              ))}
            </div>
          )}
        </div>
      </section>

      <footer className="page-footer"><span>YouGile Operations Portal <span className="footer-version">{PORTAL_VERSION}</span></span><span>Портал управления операциями</span></footer>
    </>
  );
}

function StatCard({ title, value, foot, icon: Icon, tone, onClick }: { title: string; value: string; foot: string; icon: typeof LayoutDashboard; tone: string; onClick?: () => void }) {
  const content = (
    <>
      <div className="stat-top"><span className={`stat-icon ${tone}`}><Icon size={17} /></span><span className="stat-title">{title}</span></div>
      <strong className="stat-value">{value}</strong>
      <span className="stat-foot">{foot}</span>
    </>
  );

  return onClick
    ? <button className="stat-card stat-card-button" onClick={onClick}>{content}</button>
    : <div className="stat-card">{content}</div>;
}

function WorkTypeStatsCard({
  statistics,
  error,
  onClick
}: {
  statistics: WorkTypeStatistic | null;
  error: string;
  onClick: () => void;
}) {
  const maximum = Math.max(1, ...(statistics?.items.map((item) => item.count) ?? []));

  return (
    <button className="stat-card stat-card-button work-type-stat-card" onClick={onClick} title="Открыть историю операций">
      <div className="stat-top"><span className="stat-icon orange"><Activity size={17} /></span><span className="stat-title">Назначено работ за месяц</span></div>
      <strong className="stat-value">{error ? "—" : statistics ? statistics.total.toLocaleString("ru-RU") : "—"}</strong>
      {error ? <span className="stat-foot work-type-stat-error">{error}</span> : statistics ? (
        <div className="work-type-stat-list">
          {statistics.items.map((item) => (
            <div className="work-type-stat-row" key={item.type}>
              <span>{item.label}</span>
              <span className="work-type-stat-track"><i className={`work-type-stat-fill work-type-${item.type}`} style={{ width: `${item.count ? Math.max(5, item.count / maximum * 100) : 0}%` }} /></span>
              <strong>{item.count.toLocaleString("ru-RU")}</strong>
            </div>
          ))}
        </div>
      ) : <span className="stat-foot">Загружаем статистику…</span>}
    </button>
  );
}

function SiteRow({ site, columnName }: { site: PlannedSite; columnName?: string }) {
  return (
    <div className="site-row">
      <span className="site-number">{site.siteNumber}</span>
      <span className="site-title" title={site.title}>{site.title}</span>
      {columnName
        // У площадки в АВР вместо статуса показываем, из какого столбца она взята.
        ? <span className="site-column" title={columnName}>{columnName}</span>
        : <span className={`site-status ${site.completed ? "site-status-complete" : ""}`}>{site.completed ? "Выполнена" : "В плане"}</span>}
    </div>
  );
}

type SiteSortKey = "siteNumber" | "title" | "columnName" | "assignedCount" | "completed";
type SiteSort = { key: SiteSortKey; direction: "asc" | "desc" };

function sortSites<T extends PlannedSite>(sites: T[], sort: SiteSort | null): T[] {
  if (!sort) return sites;
  const direction = sort.direction === "asc" ? 1 : -1;
  return [...sites].sort((left, right) => {
    let comparison = 0;
    switch (sort.key) {
      case "siteNumber":
        comparison = left.siteNumber.localeCompare(right.siteNumber, "ru", { numeric: true });
        break;
      case "title":
        comparison = left.title.localeCompare(right.title, "ru");
        break;
      case "columnName":
        comparison = (left.columnName ?? "").localeCompare(right.columnName ?? "", "ru");
        break;
      case "assignedCount":
        comparison = left.assignedCount - right.assignedCount;
        break;
      case "completed":
        comparison = Number(left.completed) - Number(right.completed);
        break;
    }
    return comparison * direction;
  });
}

function SortableSitesHeader({ label, sortKey, sort, onSort }: { label: string; sortKey: SiteSortKey; sort: SiteSort | null; onSort: (key: SiteSortKey) => void }) {
  const active = sort?.key === sortKey;
  return <button className="sites-sort-button" type="button" onClick={() => onSort(sortKey)} aria-label={`Сортировать по столбцу «${label}»`} title={`Сортировать по столбцу «${label}»`}>
    {label}<span aria-hidden="true">{active ? sort.direction === "asc" ? "↑" : "↓" : "↕"}</span>
  </button>;
}

function SitesPage({ sites, loadState, error, paused }: { sites: PlannedSite[]; loadState: SiteLoadState; error: string; paused: boolean }) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [sort, setSort] = useState<SiteSort | null>(null);
  const pageSize = 25;
  const filteredSites = sites.filter((site) => `${site.siteNumber} ${site.title}`.toLocaleLowerCase("ru").includes(query.trim().toLocaleLowerCase("ru")));
  const sortedSites = sortSites(filteredSites, sort);
  const pageCount = Math.max(1, Math.ceil(filteredSites.length / pageSize));
  const currentPage = Math.min(page, pageCount);
  const visibleSites = sortedSites.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const changeSort = (key: SiteSortKey) => {
    setSort((current) => ({ key, direction: current?.key === key && current.direction === "asc" ? "desc" : "asc" }));
    setPage(1);
  };

  return (
    <section className="section-view">
      <div className="eyebrow"><span className="eyebrow-line" /> ДАННЫЕ YOUGILE</div>
      <div className="sites-page-heading">
        <div><h1>Площадки в плане</h1><p>{paused ? sitesPausedText : "Активные задачи из колонки плана в YouGile."}</p></div>
        <span className="sites-total">{loadState === "ready" ? countRu(sites.length, siteForms) : "Загрузка…"}</span>
      </div>
      <div className="panel sites-table-panel">
        <div className="sites-toolbar">
          <div><strong>Список площадок</strong><span>{loadState === "ready" ? `Найдено: ${filteredSites.length.toLocaleString("ru-RU")}` : "Источник: YouGile"}</span></div>
          <label className="sites-search"><Search size={15} /><input value={query} onChange={(event) => { setQuery(event.target.value); setPage(1); }} placeholder="Поиск по номеру или адресу" /></label>
        </div>
        {paused && sites.length === 0 ? (
          <SitesPausedNote className="sites-page-message" />
        ) : loadState === "loading" ? (
          <div className="sites-page-message">Загружаем список из YouGile…</div>
        ) : loadState === "error" ? (
          <div className="sites-page-message sites-message-error">{error}</div>
        ) : filteredSites.length === 0 ? (
          <div className="sites-page-message">{query ? "По вашему запросу площадок не найдено." : "В колонке плана пока нет площадок."}</div>
        ) : (
          <>
            <div className="sites-table-header"><SortableSitesHeader label="№ площадки" sortKey="siteNumber" sort={sort} onSort={changeSort} /><SortableSitesHeader label="Площадка / адрес" sortKey="title" sort={sort} onSort={changeSort} /><SortableSitesHeader label="Инженеры" sortKey="assignedCount" sort={sort} onSort={changeSort} /><SortableSitesHeader label="Статус" sortKey="completed" sort={sort} onSort={changeSort} /></div>
            {visibleSites.map((site) => (
              <div className="sites-table-row" key={site.taskId}>
                <span className="site-number">{site.siteNumber}</span>
                <span className="site-title" title={site.title}>{site.title}</span>
                <span className="site-assignees">{site.assignedCount}</span>
                <span><span className={`site-status ${site.completed ? "site-status-complete" : ""}`}>{site.completed ? "Выполнена" : "В плане"}</span></span>
              </div>
            ))}
            <div className="sites-pagination">
              <span>Показано {(currentPage - 1) * pageSize + 1}–{Math.min(currentPage * pageSize, filteredSites.length)} из {filteredSites.length.toLocaleString("ru-RU")}</span>
              <div><button disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)}>Назад</button><span>{currentPage} / {pageCount}</span><button disabled={currentPage >= pageCount} onClick={() => setPage(currentPage + 1)}>Вперёд</button></div>
            </div>
          </>
        )}
      </div>
      <footer className="page-footer"><span>YouGile Operations Portal <span className="footer-version">{PORTAL_VERSION}</span></span><span>Обновление списка при открытии страницы · кэш API 30 секунд</span></footer>
    </section>
  );
}

/**
 * Единая таблица площадок АВР: все столбцы из «Конфигурация портала» → «АВР»
 * свалены в один список, у каждой площадки видно, из какого столбца она взята.
 * Каркас, поиск и пагинация те же, что у списка «Площадки в плане».
 */
function AvrSitesPage({ avrSites, loadState, error, paused }: { avrSites: AvrSitesList | null; loadState: SiteLoadState; error: string; paused: boolean }) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [columnFilter, setColumnFilter] = useState("");
  const [sort, setSort] = useState<SiteSort | null>(null);
  const pageSize = 25;
  const sites = avrSites?.items ?? [];
  const normalizedQuery = query.trim().toLocaleLowerCase("ru");
  const filteredSites = sites.filter((site) => {
    if (columnFilter && site.columnId !== columnFilter) return false;
    return `${site.siteNumber} ${site.title} ${site.columnName}`.toLocaleLowerCase("ru").includes(normalizedQuery);
  });
  const sortedSites = sortSites(filteredSites, sort);
  const pageCount = Math.max(1, Math.ceil(filteredSites.length / pageSize));
  const currentPage = Math.min(page, pageCount);
  const visibleSites = sortedSites.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const changeSort = (key: SiteSortKey) => {
    setSort((current) => ({ key, direction: current?.key === key && current.direction === "asc" ? "desc" : "asc" }));
    setPage(1);
  };

  return (
    <section className="section-view">
      <div className="eyebrow"><span className="eyebrow-line" /> ДАННЫЕ YOUGILE</div>
      <div className="sites-page-heading">
        <div><h1>Площадки в АВР</h1><p>{paused ? sitesPausedText : "Активные задачи из столбцов АВР в YouGile."}</p></div>
        <span className="sites-total">{loadState === "ready" ? countRu(sites.length, siteForms) : "Загрузка…"}</span>
      </div>
      <div className="panel sites-table-panel">
        <div className="sites-toolbar">
          <div><strong>Список площадок</strong><span>{loadState === "ready" ? `Найдено: ${filteredSites.length.toLocaleString("ru-RU")}` : "Источник: YouGile"}</span></div>
          <label className="sites-search"><Search size={15} /><input value={query} onChange={(event) => { setQuery(event.target.value); setPage(1); }} placeholder="Поиск по номеру, адресу или столбцу" /></label>
        </div>
        {/* Фильтр по столбцам имеет смысл только когда их несколько: при одном столбце он занимает место и ничего не фильтрует. */}
        {loadState === "ready" && avrSites && avrSites.columns.length > 1 && (
          <div className="avr-column-filter">
            <button className={!columnFilter ? "avr-column-chip avr-column-chip-active" : "avr-column-chip"} onClick={() => { setColumnFilter(""); setPage(1); }}>
              Все столбцы · {countRu(sites.length, siteForms)}
            </button>
            {avrSites.columns.map((column) => (
              <button
                key={column.id}
                className={columnFilter === column.id ? "avr-column-chip avr-column-chip-active" : "avr-column-chip"}
                onClick={() => { setColumnFilter(column.id); setPage(1); }}
              >
                {column.name || "Без названия"} · {countRu(column.count, siteForms)}
              </button>
            ))}
          </div>
        )}
        {paused && sites.length === 0 ? (
          <SitesPausedNote className="sites-page-message" />
        ) : loadState === "loading" ? (
          <div className="sites-page-message">Загружаем список из YouGile…</div>
        ) : loadState === "error" ? (
          <div className="sites-page-message sites-message-error">{error}</div>
        ) : !avrSites || avrSites.columns.length === 0 ? (
          <div className="sites-page-message">Столбцы АВР не добавлены в конфигурации портала.</div>
        ) : filteredSites.length === 0 ? (
          <div className="sites-page-message">{query || columnFilter ? "По вашему запросу площадок не найдено." : "В столбцах АВР пока нет площадок."}</div>
        ) : (
          <>
            <div className="sites-table-header avr-sites-table"><SortableSitesHeader label="№ площадки" sortKey="siteNumber" sort={sort} onSort={changeSort} /><SortableSitesHeader label="Площадка / адрес" sortKey="title" sort={sort} onSort={changeSort} /><SortableSitesHeader label="Столбец" sortKey="columnName" sort={sort} onSort={changeSort} /><SortableSitesHeader label="Инженеры" sortKey="assignedCount" sort={sort} onSort={changeSort} /><SortableSitesHeader label="Статус" sortKey="completed" sort={sort} onSort={changeSort} /></div>
            {visibleSites.map((site) => (
              <div className="sites-table-row avr-sites-table" key={site.taskId}>
                <span className="site-number">{site.siteNumber || "—"}</span>
                <span className="site-title" title={site.title}>{site.title}</span>
                <span className="site-column" title={site.columnName}>{site.columnName || "Без названия"}</span>
                <span className="site-assignees">{site.assignedCount}</span>
                <span><span className={`site-status ${site.completed ? "site-status-complete" : ""}`}>{site.completed ? "Выполнена" : "В плане"}</span></span>
              </div>
            ))}
            <div className="sites-pagination">
              <span>Показано {(currentPage - 1) * pageSize + 1}–{Math.min(currentPage * pageSize, filteredSites.length)} из {filteredSites.length.toLocaleString("ru-RU")}</span>
              <div><button disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)}>Назад</button><span>{currentPage} / {pageCount}</span><button disabled={currentPage >= pageCount} onClick={() => setPage(currentPage + 1)}>Вперёд</button></div>
            </div>
          </>
        )}
      </div>
      <footer className="page-footer"><span>YouGile Operations Portal <span className="footer-version">{PORTAL_VERSION}</span></span><span>Обновление списка при открытии страницы · кэш API 2 минуты</span></footer>
    </section>
  );
}

export function AssignmentPage({
  sites,
  loadState,
  avrSites,
  avrLoadState,
  onComplete,
  pointMode = false
}: {
  sites: PlannedSite[];
  loadState: SiteLoadState;
  avrSites: AvrSitesList | null;
  avrLoadState: SiteLoadState;
  onComplete: () => void;
  pointMode?: boolean;
}) {
  const [users, setUsers] = useState<AssignmentUser[]>([]);
  const [pointAvrSites, setPointAvrSites] = useState<AvrSitesList | null>(null);
  const [pointAvrState, setPointAvrState] = useState<SiteLoadState>("loading");
  const [usersState, setUsersState] = useState<SiteLoadState>("loading");
  const [usersError, setUsersError] = useState("");
  const [selectedTaskIds, setSelectedTaskIds] = useState<string[]>([]);
  const [targetUserId, setTargetUserId] = useState("");
  const [userQuery, setUserQuery] = useState("");
  const [comment, setComment] = useState("");
  const [selectedCommentTemplate, setSelectedCommentTemplate] = useState("");
  const commentTemplates = useSavedCommentTemplates(pointMode);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [preview, setPreview] = useState<AssignmentPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [operationId, setOperationId] = useState("");
  const [operation, setOperation] = useState<AssignmentOperation | null>(null);
  const [operationError, setOperationError] = useState("");
  const pageSize = 25;
  const previewStepRef = useRef<HTMLDivElement>(null);
  const operationStepRef = useRef<HTMLDivElement>(null);
  const stepKey = operationId ? "operation" : preview ? "preview" : null;
  const stepRef = stepKey === "operation" ? operationStepRef : previewStepRef;
  useStepScroll(stepKey, stepRef);

  useEffect(() => {
    if (!pointMode) return;
    const controller = new AbortController();
    let retry: ReturnType<typeof setTimeout> | undefined;
    let active = true;
    const loadAvrSites = async () => {
      try {
        const response = await apiFetch("/api/sites/in-avr", { signal: controller.signal });
        const data = await response.json() as AvrSitesList & { paused?: boolean; error?: string };
        if (!response.ok) throw new Error(data.error ?? "Не удалось загрузить площадки АВР.");
        if (!active) return;
        setPointAvrSites(data);
        setPointAvrState("ready");
        if (data.paused) retry = setTimeout(() => void loadAvrSites(), pausedSitesRetryMs);
      } catch {
        if (!active || controller.signal.aborted) return;
        setPointAvrState("error");
      }
    };
    void loadAvrSites();
    return () => {
      active = false;
      controller.abort();
      if (retry) clearTimeout(retry);
    };
  }, [pointMode]);

  useEffect(() => {
    const controller = new AbortController();
    apiFetch("/api/users", { signal: controller.signal }).then(async (response) => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Не удалось загрузить сотрудников.");
      return data as { items: AssignmentUser[] };
    }).then((userData) => {
      setUsers(userData.items);
      setUsersState("ready");
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      setUsersError(error instanceof Error ? error.message : "Не удалось загрузить данные.");
      setUsersState("error");
    });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!operationId) return;
    let active = true;
    let timeout: ReturnType<typeof setTimeout>;

    const poll = async () => {
      try {
        const response = await apiFetch(`/api/operations/${encodeURIComponent(operationId)}`);
        const data = await response.json() as AssignmentOperation & { error?: string };
        if (!response.ok) throw new Error(data.error ?? "Не удалось получить статус операции.");
        if (!active) return;
        setOperation(data);
        if (data.status === "SUCCEEDED" || data.status === "PARTIAL" || data.status === "FAILED") {
          onComplete();
          return;
        }
        timeout = setTimeout(poll, 1200);
      } catch (error) {
        if (!active) return;
        setOperationError(error instanceof Error ? error.message : "Не удалось получить статус операции.");
        timeout = setTimeout(poll, 2500);
      }
    };

    void poll();
    return () => {
      active = false;
      clearTimeout(timeout);
    };
  }, [operationId, onComplete]);

  const selectableSites = useMemo(() => {
    if (!pointMode) return sites;
    const byTaskId = new Map<string, PlannedSite & { sourceLabel?: string }>();
    for (const site of sites) byTaskId.set(site.taskId, { ...site, sourceLabel: "План" });
    for (const site of [...(avrSites?.items ?? []), ...(pointAvrSites?.items ?? [])]) {
      if (!byTaskId.has(site.taskId)) byTaskId.set(site.taskId, { ...site, sourceLabel: site.columnName });
    }
    return [...byTaskId.values()].sort((left, right) =>
      compareSiteNumbers(left.siteNumber, right.siteNumber) || left.title.localeCompare(right.title, "ru")
    );
  }, [pointMode, sites, avrSites, pointAvrSites]);
  const filteredSites = selectableSites.filter((site) =>
    `${site.siteNumber} ${site.title}`.toLocaleLowerCase("ru").includes(query.trim().toLocaleLowerCase("ru"))
  );
  const pageCount = Math.max(1, Math.ceil(filteredSites.length / pageSize));
  const currentPage = Math.min(page, pageCount);
  const visibleSites = filteredSites.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const userNameById = new Map(users.map((user) => [user.id, user.name]));
  const alreadyAssignedCount = preview?.items.filter((item) => item.alreadyAssigned).length ?? 0;
  const operationPending = operationId !== "" && (!operation || operation.status === "QUEUED" || operation.status === "RUNNING");
  const pointCommentLimit = 4000;
  const commentTooLong = comment.trim().length > pointCommentLimit;

  function updateComment(text: string) {
    setComment(text);
    setPreview(null);
    setNotice("");
  }

  const updateSelection = (taskId: string, checked: boolean) => {
    setSelectedTaskIds((current) => {
      if (checked) return pointMode ? [taskId] : current.includes(taskId) ? current : [...current, taskId];
      return current.filter((id) => id !== taskId);
    });
    setPreview(null);
    setNotice("");
  };

  const previewChanges = async () => {
    setBusy(true);
    setNotice("");
    setPreview(null);
    try {
      const response = await apiFetch("/api/assignments/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ taskIds: selectedTaskIds, userId: targetUserId })
      });
      const data = await response.json() as AssignmentPreview & { error?: string };
      if (!response.ok) throw new Error(data.error ?? "Не удалось проверить назначения.");
      setPreview(data);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Не удалось проверить назначения.");
    } finally {
      setBusy(false);
    }
  };

  const confirmAssignment = async () => {
    if (!preview) return;
    setBusy(true);
    setNotice("");
    setOperationError("");
    setOperation(null);
    try {
      const response = await apiFetch("/api/assignments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          taskIds: preview.items.map((item) => item.taskId),
          userId: preview.user.id,
          comment: pointMode ? comment : undefined,
          pointAssignmentNotice: pointMode
        })
      });
      const data = await response.json() as { operationId?: string; error?: string };
      if (!response.ok) throw new Error(data.error ?? "Не удалось запустить назначение.");
      if (!data.operationId) throw new Error("Сервер не вернул номер операции.");
      setOperationId(data.operationId);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Не удалось запустить назначение.");
    } finally {
      setBusy(false);
    }
  };

  const resetAssignment = () => {
    setSelectedTaskIds([]);
    setTargetUserId("");
    setUserQuery("");
    setComment("");
    setSelectedCommentTemplate("");
    setPreview(null);
    setOperationId("");
    setOperation(null);
    setOperationError("");
    setNotice("");
  };

  return (
    <section className="section-view assignment-page">
      <div className="eyebrow"><span className="eyebrow-line" /> ИЗМЕНЕНИЯ ПРИМЕНЯЮТСЯ ТОЛЬКО ПОСЛЕ ПОДТВЕРЖДЕНИЯ</div>
      <div className="sites-page-heading">
        <div><h1>{pointMode ? "Точечное назначение инженера" : "Массовое назначение инженеров"}</h1><p>{pointMode ? "Введите ФИО инженера, выберите одну площадку и напишите комментарий." : "Выберите инженера и площадки. Перед записью сверим текущих ответственных в YouGile."}</p></div>
        <span className="sites-total">{selectedTaskIds.length.toLocaleString("ru-RU")} выбрано</span>
      </div>

      {usersError && <div className="assignment-error">{usersError}</div>}

      <div className="assignment-layout">
        <div className="panel assignment-sites-panel">
          <div className="assignment-panel-heading">
            <div><h2>1. {pointMode ? "Выберите площадку" : "Выберите площадки"}</h2><p>План напрямую загружен из колонки YouGile.</p></div>
            {selectedTaskIds.length > 0 && <button className="text-button" onClick={() => { setSelectedTaskIds([]); setPreview(null); }}>Сбросить</button>}
          </div>
          <label className="sites-search assignment-search"><Search size={15} /><input value={query} onChange={(event) => { setQuery(event.target.value); setPage(1); setPreview(null); }} placeholder="Поиск по номеру или адресу" /></label>
          {pointMode && (pointAvrState === "error" || avrLoadState === "error") && !pointAvrSites && !avrSites && <div className="sites-page-message sites-message-error">Не удалось загрузить площадки АВР. Сейчас доступны только площадки из плана.</div>}
          {pointMode && pointAvrState === "loading" && avrLoadState === "loading" && <div className="sites-page-message">Загружаем площадки АВР…</div>}
          {loadState === "loading" ? <div className="sites-page-message">Загружаем план…</div> :
            loadState === "error" ? <div className="sites-page-message sites-message-error">Не удалось загрузить план. Вернитесь к разделу «Площадки» и проверьте соединение.</div> :
              filteredSites.length === 0 ? <div className="sites-page-message">Площадки не найдены.</div> : (
                <>
                  <div className="assignment-sites-list">
                    {visibleSites.map((site) => {
                      const checked = selectedTaskIds.includes(site.taskId);
                      return (
                        <label className={`assignment-site-option ${checked ? "assignment-site-selected" : ""}`} key={site.taskId}>
                          <input type={pointMode ? "radio" : "checkbox"} name={pointMode ? "point-site" : undefined} checked={checked} onChange={(event) => updateSelection(site.taskId, event.target.checked)} />
                          <span className="site-number">{site.siteNumber}</span>
                          <span className="site-title" title={site.title}>{site.title}</span>
                          {"sourceLabel" in site && typeof site.sourceLabel === "string" && <span className="site-source-label">{site.sourceLabel}</span>}
                          <span className="site-assignees">{site.assignedCount} назн.</span>
                        </label>
                      );
                    })}
                  </div>
                  <div className="sites-pagination assignment-pagination">
                    <span>Показано {(currentPage - 1) * pageSize + 1}–{Math.min(currentPage * pageSize, filteredSites.length)} из {filteredSites.length.toLocaleString("ru-RU")}</span>
                    <div><button disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)}>Назад</button><span>{currentPage} / {pageCount}</span><button disabled={currentPage >= pageCount} onClick={() => setPage(currentPage + 1)}>Вперёд</button></div>
                  </div>
                </>
              )}
        </div>

        <div className="assignment-controls">
          <div className="panel assignment-step-panel">
            <div className="assignment-panel-heading"><div><h2>2. Выберите инженера</h2><p>Сотрудник получит доступ к выбранным задачам.</p></div></div>
            {usersState === "loading" ? <div className="assignment-loading">Загружаем сотрудников YouGile…</div> :
              usersState === "error" ? <div className="assignment-error">{usersError}</div> : (
                <label className="field-label">Инженер
                  {pointMode ? <><input list="point-assignment-users" value={userQuery} placeholder="Начните вводить ФИО" onChange={(event) => {
                    const value = event.target.value;
                    setUserQuery(value); setPreview(null); setNotice("");
                    const match = users.find((user) => user.name.toLocaleLowerCase("ru") === value.trim().toLocaleLowerCase("ru"));
                    setTargetUserId(match?.id ?? "");
                  }} /><datalist id="point-assignment-users">{users.map((user) => <option key={user.id} value={user.name} />)}</datalist></> : <select value={targetUserId} onChange={(event) => { setTargetUserId(event.target.value); setPreview(null); setNotice(""); }}><option value="">Выберите сотрудника</option>{users.map((user) => <option key={user.id} value={user.id}>{user.name}{user.status === "offline" ? " · не в сети" : ""}</option>)}</select>}
                </label>
              )}
            {pointMode && (
              <>
                <SavedCommentTemplatePicker
                  {...commentTemplates}
                  selectedId={selectedCommentTemplate}
                  disabled={busy || operationPending}
                  onSelect={setSelectedCommentTemplate}
                  onInsert={updateComment}
                />
                <label className="field-label">
                  Комментарий к назначению
                  <textarea
                    rows={4}
                    maxLength={pointCommentLimit}
                    value={comment}
                    disabled={busy || operationPending}
                    placeholder="Напишите комментарий, который появится в чате задачи"
                    onChange={(event) => updateComment(event.target.value)}
                  />
                </label>
                {(comment.includes("${data}") || comment.includes("${time}")) && (
                  <p className="comment-template-hint">Для точечного назначения подставьте дату <code>{"${data}"}</code> и время <code>{"${time}"}</code> вручную.</p>
                )}
                {commentTooLong && <p className="assignment-error" role="alert">Сократите комментарий до 4 000 символов.</p>}
              </>
            )}
            <button className="btn-primary assignment-preview-button" disabled={busy || selectedTaskIds.length === 0 || !targetUserId || (pointMode && (!comment.trim() || commentTooLong)) || usersState !== "ready" || loadState !== "ready"} onClick={() => void previewChanges()}>
              {busy ? "Проверяем…" : <><ShieldCheck size={16} /> Проверить изменения</>}
            </button>
            {notice && <div className="assignment-error">{notice}</div>}
          </div>

          {preview && (
            <div className="panel assignment-preview-panel" ref={previewStepRef}>
              <div className="assignment-panel-heading"><div><h2>3. Предпросмотр</h2><p>{preview.user.name} · {countRu(preview.items.length, siteForms)}</p></div><span className="preview-valid-label"><CheckCircle2 size={14} /> Проверено</span></div>
              <div className="preview-summary">Будет добавлен новый ответственный. Текущие инженеры останутся назначенными.</div>
              {pointMode && <div className="preview-summary">Комментарий в чат: {comment}</div>}
              <div className="assignment-preview-list">
                {preview.items.map((item) => (
                  <div className="assignment-preview-row" key={item.taskId}>
                    <span className="site-number">{item.siteNumber}</span>
                    <span className="site-title" title={item.title}>{item.title}</span>
                    <span className={item.alreadyAssigned ? "preview-already" : "preview-add"}>
                      {item.alreadyAssigned ? "Уже назначен" : `+ ${preview.user.name}`}
                    </span>
                    <small title={item.currentUserIds.map((id) => userNameById.get(id) ?? id).join(", ")}>
                      Сейчас: {item.currentUserIds.map((id) => userNameById.get(id) ?? id).join(", ") || "нет ответственных"}
                    </small>
                  </div>
                ))}
              </div>
              {alreadyAssignedCount === preview.items.length ? (
                <div className="assignment-result-info">Этот инженер уже назначен на все выбранные площадки — изменений не требуется.</div>
              ) : (
                <>
                  <button className="btn-primary assignment-confirm-button" disabled={busy || operationPending} onClick={() => void confirmAssignment()}>
                    <CheckCircle2 size={16} /> {busy ? "Запускаем…" : "Подтвердить и назначить"}
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {operationId && (
        <div className={`panel assignment-operation ${operation && ["SUCCEEDED", "PARTIAL", "FAILED"].includes(operation.status) ? "assignment-operation-done" : ""}`} ref={operationStepRef}>
          <div className="assignment-panel-heading">
            <div><h2>{operation?.status === "SUCCEEDED" ? "Назначение завершено" : operation?.status === "PARTIAL" || operation?.status === "FAILED" ? "Результат операции" : "Выполняем назначение"}</h2><p>{operation?.message ?? "Задание добавлено в очередь YouGile."}</p></div>
            {operation && <span className="sites-total">{operation.completed} / {operation.total}</span>}
          </div>
          {operationPending && <div className="operation-progress"><span style={{ transform: `scaleX(${operation && operation.total > 0 ? operation.completed / operation.total : 0.02})` }} /></div>}
          {operationError && <p className="assignment-error">{operationError}</p>}
          {operation && operation.failed > 0 && <div className="operation-failures">{operation.items.filter((item) => item.status === "FAILED").map((item) => <p key={item.siteId}>Площадка {item.siteId}: {item.errorMessage}</p>)}</div>}
          {(Boolean(operationError) || Boolean(operation && (operation.failed > 0 || operation.errorDetails || ["FAILED", "PARTIAL"].includes(operation.status)))) && (
            <ErrorDiagnostics payload={operationDiagnosticsPayload({ action: "Назначение инженера вручную", operation, apiError: operationError || null })} />
          )}
          {operation && ["SUCCEEDED", "PARTIAL", "FAILED"].includes(operation.status) && <button className="outline-button assignment-new-button" onClick={resetAssignment}><RefreshCw size={14} /> Новое назначение</button>}
        </div>
      )}
      <footer className="page-footer"><span>YouGile Operations Portal <span className="footer-version">{PORTAL_VERSION}</span></span><span>Операции журналируются · обрабатываются последовательно</span></footer>
    </section>
  );
}

function SectionPage({ section, health }: { section: Exclude<Section, "Личный кабинет" | "Управление работами в YouGile" | "DAPS" | "1ЛТП" | "Календарь" | "Календарь отпусков" | "Производственный календарь" | "График на день" | "Работы за день" | "Настройки календаря" | "Журнал блокировок 1ЛТП" | "Справочник ресурсов 1ЛТП" | "Дашборды Metabase" | "Передача смены 1ЛТП" | "Сводный отчет по смене" | "Netbox" | "Генератор Площадок" | "Ежедневный отчет по KPI" | "Согласование/Оповещение" | "Согласование АВР" | "Актирование АВР" | "Акт возврата оборудования" | "Формирование письма АВР" | "Настройки актирования АВР" | "Настройки согласования" | "Настройки согласования АВР" | "Площадки" | "Площадки АВР" | "Массовое назначение инженеров" | "Точечное назначение инженера" | "Снять инженеров" | "Написать комментарий" | "Проверить работы" | "Таблица работ (Р7)" | "История" | "Настройки" | "Учётные записи" | "Логирование" | "Конфигурация портала">; health: Health }) {
  const content = {
    "Снять инженеров": {
      icon: UsersRound,
      title: "Массовое снятие с площадки",
      description: "Выберите XLSX-файл и проверьте назначения перед снятием инженеров с площадок.",
      points: ["Источник — загруженный или сохранённый XLSX", "Предпросмотр текущих и оставшихся ответственных", "Снятие только инженеров из выбранных строк"]
    },
    Аудит: {
      icon: ClipboardCheck,
      title: "Проверка назначений",
      description: "Сверяйте план работ с ответственными в YouGile и находите расхождения до начала работ.",
      points: ["Сверка ID площадок и задач", "Проверка назначенных пользователей", "Отчёт с причинами расхождений"]
    },
    "Управление работами в YouGile": {
      icon: LayoutDashboard,
      title: "Управление работами в YouGile",
      description: "",
      points: []
    }
  }[section];
  const Icon = content.icon;

  return (
    <section className="section-view">
      <div className="eyebrow"><span className="eyebrow-line" /> РАБОЧЕЕ ПРОСТРАНСТВО</div>
      <div className="section-hero">
        <span className="section-hero-icon"><Icon size={22} /></span>
        <div><h1>{content.title}</h1><p>{content.description}</p></div>
      </div>
      <div className="section-columns">
        <div className="panel section-panel">
          <div className="panel-heading"><div><h2>Возможности раздела</h2><p>Планируемый функционал после переноса сценариев</p></div></div>
          <ul className="feature-list">{content.points.map((point) => <li key={point}><span><Check size={13} /></span>{point}</li>)}</ul>
          <div className="section-notice"><Activity size={17} /><span>{health === "ok" ? "API доступно. Бизнес-сценарии ещё не перенесены из n8n." : "Для работы раздела нужно подключить API и перенести сценарии из n8n."}</span></div>
        </div>
        <div className="panel migration-panel">
          <span className="migration-icon"><FileSpreadsheet size={19} /></span>
          <h2>Безопасный перенос</h2>
          <p>Сначала данные и интеграции. Затем предпросмотр и только после подтверждения — запись изменений в YouGile.</p>
          <div className="migration-step"><span>1</span> Подключить справочники <span className="migration-state">В ПЛАНЕ</span></div>
          <div className="migration-step"><span>2</span> Реализовать API сценария <span className="migration-state">В ПЛАНЕ</span></div>
          <div className="migration-step"><span>3</span> Приёмка на тестовых данных <span className="migration-state">В ПЛАНЕ</span></div>
        </div>
      </div>
      <footer className="page-footer"><span>YouGile Operations Portal <span className="footer-version">{PORTAL_VERSION}</span></span><span><ShieldCheck size={14} /> План предусматривает подтверждение перед записью</span></footer>
    </section>
  );
}

export default App;
