import { useCallback, useEffect, useState } from "react";

/**
 * Разделы портала и их адреса.
 *
 * Слаги латинскими буквами: кириллица в URL кодируется процентами и выглядит
 * неаккуратно в закладках, письмах и логах. Слаг — часть контракта: переименование
 * ломает сохранённые ссылки, поэтому менять его нужно вместе с редиректом со старого.
 *
 * Управление работами в YouGile — это корень `/`, а не `/management`: он открывается
 * по умолчанию и должен выглядеть как главная страница портала.
 */
export type Section =
  | "Управление работами в YouGile"
  | "DAPS"
  | "1ЛТП"
  | "Календарь"
  | "Календарь отпусков"
  | "Производственный календарь"
  | "График на день"
  | "Работы за день"
  | "Настройки календаря"
  | "Журнал блокировок 1ЛТП"
  | "Справочник ресурсов 1ЛТП"
  | "Дашборды Metabase"
  | "Передача смены 1ЛТП"
  | "Сводный отчет по смене"
  | "Ежедневный отчет по KPI"
  | "Netbox"
  | "Генератор Площадок"
  | "Площадки"
  | "Площадки АВР"
  | "Массовое назначение инженеров"
  | "Точечное назначение инженера"
  | "Снять инженеров"
  | "Написать комментарий"
  | "Проверить работы"
  | "Таблица работ (Р7)"
  | "Согласование/Оповещение"
  | "Согласование АВР"
  | "Настройки согласования АВР"
  | "Актирование АВР"
  | "Акт возврата оборудования"
  | "Формирование письма АВР"
  | "Настройки актирования АВР"
  | "Настройки согласования"
  | "Планирование Работ"
  | "Аудит"
  | "История"
  | "Настройки"
  | "Учётные записи"
  | "Логирование"
  | "Конфигурация портала"
  | "Личный кабинет";

export const sectionSlugs: Record<Section, string> = {
  "Управление работами в YouGile": "",
  "DAPS": "daps",
  "1ЛТП": "1ltp",
  "Календарь": "2ltp",
  "Календарь отпусков": "2ltp/calendar",
  "Производственный календарь": "2ltp/production-calendar",
  "График на день": "2ltp/production-calendar/day",
  "Работы за день": "2ltp/production-calendar/works",
  "Настройки календаря": "2ltp/settings",
  "Журнал блокировок 1ЛТП": "1ltp/blocks-log",
  "Справочник ресурсов 1ЛТП": "1ltp/resources",
  "Дашборды Metabase": "1ltp/metabase",
  "Передача смены 1ЛТП": "1ltp/shift-report",
  "Сводный отчет по смене": "1ltp/shift-summary",
  "Ежедневный отчет по KPI": "daps/daily-kpi",
  "Netbox": "daps/netbox",
  "Генератор Площадок": "daps/site-generator",
  "Площадки": "sites",
  "Площадки АВР": "sites/avr",
  "Массовое назначение инженеров": "assign",
  "Точечное назначение инженера": "assign-one",
  "Снять инженеров": "remove",
  "Написать комментарий": "comment",
  "Проверить работы": "work-check",
  "Таблица работ (Р7)": "r7-works",
  "Согласование/Оповещение": "coordination",
  "Согласование АВР": "coordination/avr",
  "Настройки согласования АВР": "coordination/avr/settings",
  "Актирование АВР": "coordination/avr-acts",
  "Акт возврата оборудования": "coordination/avr-acts/equipment-return",
  "Формирование письма АВР": "coordination/avr-acts/letter",
  "Настройки актирования АВР": "coordination/avr-acts/settings",
  "Настройки согласования": "coordination/settings",
  "Планирование Работ": "planning",
  "Аудит": "audit",
  "История": "history",
  "Настройки": "settings",
  "Учётные записи": "admin/users",
  "Логирование": "admin/logs",
  "Конфигурация портала": "admin/config",
  "Личный кабинет": "profile"
};

const slugToSection = new Map<string, Section>(
  Object.entries(sectionSlugs).map(([section, slug]) => [slug, section as Section])
);

export function pathFromSection(section: Section): string {
  const slug = sectionSlugs[section];
  return slug ? `/${slug}` : "/";
}

/** Раздел по pathname или null, если такого адреса нет. */
export function sectionFromPath(pathname: string): Section | null {
  const slug = pathname.replace(/^\/+/, "").replace(/\/+$/, "");
  return slugToSection.get(slug) ?? null;
}

export type Navigate = (section: Section, options?: { replace?: boolean; search?: URLSearchParams }) => void;

/**
 * Раздел портала живёт в URL, а не в состоянии компонента.
 *
 * Почему так: ссылку на раздел можно отправить коллеге, сохранить в закладки и
 * открыть после перезагрузки страницы или в новой вкладке. Кнопки меню вызывают
 * navigate(), а не меняют состояние, поэтому «назад» в браузере работает.
 *
 * Неизвестный адрес не считается ошибкой: возвращается `null`, и раздел
 * нормализуется вызывающим кодом (см. `syncSectionUrl`).
 */
export function useSectionUrl(): [Section, Navigate] {
  const [section, setSection] = useState<Section>(
    () => sectionFromPath(window.location.pathname) ?? "Управление работами в YouGile"
  );

  useEffect(() => {
    const onPopState = () => {
      setSection(sectionFromPath(window.location.pathname) ?? "Управление работами в YouGile");
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const navigate = useCallback<Navigate>((next, options) => {
    const path = pathFromSection(next);
    const query = options?.search?.toString();
    const search = query ? `?${query}` : "";
    if (window.location.pathname !== path || (options?.search && window.location.search !== search)) {
      const method = options?.replace ? "replaceState" : "pushState";
      window.history[method](null, "", path + search);
    }
    setSection(next);
  }, []);

  return [section, navigate];
}

/**
 * Приводит адресную строку в соответствие с разделом, который реально открыт.
 *
 * Нужен для трёх случаев: неизвестный путь, раздел без прав (например, админ-раздел
 * после смены роли) и лишний слеш. `replaceState`, а не `pushState`: это не новая
 * страница в истории, а исправление адреса, поэтому «назад» не должен в неё попадать.
 */
export function syncSectionUrl(section: Section): void {
  const path = pathFromSection(section);
  if (window.location.pathname !== path) {
    window.history.replaceState(null, "", path);
  }
}
