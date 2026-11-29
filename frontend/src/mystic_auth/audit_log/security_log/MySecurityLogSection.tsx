import React from "react";
import { History } from "lucide-react";
import { useTranslation } from "react-i18next";

import Card from "../../ui/cards/Card";
import SectionHeading from "../../ui/navigation/SectionHeading";
import DataTable from "../../ui/DataTable/DataTable";
import LoadingState from "../../ui/feedback/LoadingState";
import Pagination from "../../ui/navigation/Pagination";
import { Button } from "../../ui/buttons/Button";
import { useDebouncedValue } from "../../ui/hooks/useDebouncedValue";
import { nextSortState } from "../../ui/hooks/useSortState";
import { usePageResetOn } from "../../ui/hooks/usePageResetOn";
import { useMySecurityAuditLogQuery, useMyLoginTrendQuery } from "./securityLogQueries";
import { getSecurityColumns } from "./securityLogColumns";
import SecurityFilterBar from "./SecurityFilterBar";
import LoginTrendChart from "./LoginTrendChart";
import SecurityDetailsDrawer from "./SecurityDetailsDrawer";
import {
    ALL_VALUE, PAGE_SIZE, toBoolFilter, totalPagesFor, useTimeRangeParams, timeRangeLabel,
    DEFAULT_TIME_RANGE, type TimeRangeState,
} from "../auditLogListConfig";
import { useDrawerNavigation } from "../useDrawerNavigation";
import type { FilterChip } from "../../ui/filters/FilterChips";
import { useLanguageStore } from "../../store/languageStore";
import { useMySecurityLogUiStore } from "./securityLogUiStore";
import { listErrorMessage } from "../../api/apiError";
import { humanizeSecurityEventType } from "./securityLogEventTypes";

/** "Security events" tab's "My activity" sub-tab: the caller's own login/
 * logout/lifecycle events, plus their own login-trend chart. */
const MySecurityLogSection: React.FC = () => {
    const { t } = useTranslation("audit_log");
    // See AllAuthorizationLogSection.tsx's matching comment: dates use chromeLanguage, not
    // pageLanguage.
    const language = useLanguageStore((s) => s.chromeLanguage);
    // Backed by useMySecurityLogUiStore - see AllSecurityLogSection's matching comment.
    const { eventType, ipAddress, success, sortKey, sortDir, range, customFrom, customTo, update } =
        useMySecurityLogUiStore();
    const timeRange: TimeRangeState = { range, customFrom, customTo };
    const setTimeRange = (next: TimeRangeState) => update(next);
    const setEventType = (value: string) => update({ eventType: value });
    const setIpAddress = (value: string) => update({ ipAddress: value });
    const setSuccess = (value: string) => update({ success: value });
    const sort = { key: sortKey, direction: sortDir };
    const toggleSort = (key: string) => {
        const next = nextSortState(sort, key);
        update({ sortKey: next.key, sortDir: next.direction });
    };
    const debouncedIpAddress = useDebouncedValue(ipAddress);
    const rangeParams = useTimeRangeParams(timeRange);
    const [page, setPage] = usePageResetOn(
        `${sort.key}|${sort.direction}|${eventType}|${debouncedIpAddress}|${success}|${rangeParams.from}|${rangeParams.to}`
    );

    const { data, error, isFetching, isLoading, isError, isPlaceholderData } = useMySecurityAuditLogQuery(page, PAGE_SIZE, {
        eventType: eventType || undefined,
        ipAddress: debouncedIpAddress || undefined,
        success: toBoolFilter(success),
        sortBy: sort.key,
        sortDir: sort.direction,
        from: rangeParams.from,
        to: rangeParams.to,
    });
    const trend = useMyLoginTrendQuery(rangeParams.days, rangeParams.from, rangeParams.to);

    const drawer = useDrawerNavigation(data, page, setPage, !isPlaceholderData && !isFetching);
    const hasNonRangeFilters = eventType !== ALL_VALUE || !!ipAddress || success !== ALL_VALUE;
    const isRangeActive = range !== DEFAULT_TIME_RANGE || (range === "custom" && !!customFrom && !!customTo);
    const clearAll = () =>
        update({ eventType: ALL_VALUE, ipAddress: "", success: ALL_VALUE, range: DEFAULT_TIME_RANGE, customFrom: "", customTo: "" });
    const chips: FilterChip[] = [
        ...(isRangeActive
            ? [{ key: "range", label: timeRangeLabel(timeRange, t), onClear: () => setTimeRange({ range: DEFAULT_TIME_RANGE, customFrom: "", customTo: "" }) }]
            : []),
        ...(eventType !== ALL_VALUE ? [{ key: "eventType", label: t(`security.filterBar.eventLabels.${eventType}`, { defaultValue: humanizeSecurityEventType(eventType) }), onClear: () => setEventType(ALL_VALUE) }] : []),
        ...(ipAddress ? [{ key: "ip", label: ipAddress, onClear: () => setIpAddress("") }] : []),
        ...(success !== ALL_VALUE
            ? [{ key: "success", label: t(`security.results.${success === "true" ? "success" : "failed"}`), onClear: () => setSuccess(ALL_VALUE) }]
            : []),
    ];

    const isEmpty = !isLoading && !isError && (data?.rows.length ?? 0) === 0;
    const showRangeEmpty = isEmpty && !hasNonRangeFilters;
    const emptyMessage = showRangeEmpty ? t("security.emptyRange", { days: rangeParams.days }) : t("security.emptyFiltered");
    const emptyAction = showRangeEmpty
        ? rangeParams.days < 90 && (
            <Button type="button" size="sm" onClick={() => setTimeRange({ range: "90", customFrom: "", customTo: "" })}>
                {t("shared.showLast90Days")}
            </Button>
        )
        : hasNonRangeFilters && (
            <Button type="button" variant="outline" size="sm" onClick={clearAll}>
                {t("shared.clearFilters")}
            </Button>
        );

    return (
        <>
            <Card className="p-4 mb-4">
                <SectionHeading level="subsection" as="h3" className="mb-1">{t("security.signInActivity")}</SectionHeading>
                <p className="mb-3 text-sm text-fg-muted">{t("security.signInActivityDescription")}</p>
                <LoginTrendChart
                    data={trend.data}
                    isLoading={trend.isLoading}
                    isFetching={trend.isFetching}
                    isError={trend.isError}
                    errorMessage={listErrorMessage(trend.error, t("security.forbidden"))}
                />
            </Card>
            <SecurityFilterBar
                timeRange={timeRange} setTimeRange={setTimeRange}
                search="" setSearch={() => {}} mine
                eventType={eventType} setEventType={setEventType}
                ipAddress={ipAddress} setIpAddress={setIpAddress}
                success={success} setSuccess={setSuccess}
                chips={chips} onClearAll={clearAll}
                isFetching={isFetching}
                totalResults={data?.total}
            />
            {isLoading ? (
                <div className="flex min-h-64 items-center justify-center [scrollbar-gutter:stable]">
                    <LoadingState message={t("ui_text:loading")} />
                </div>
            ) : (
                <DataTable
                    ariaLabel={t("tabs.securityEvents")}
                    columns={getSecurityColumns(t, language)}
                    rows={data?.rows}
                    rowKey={(e) => e.id}
                    isFetching={isFetching}
                    isError={isError}
                    errorMessage={listErrorMessage(error, t("security.forbidden"))}
                    emptyMessage={emptyMessage}
                    emptyAction={emptyAction}
                    emptyIcon={<History size={32} aria-hidden="true" />}
                    sort={sort}
                    onSortChange={toggleSort}
                    startIndex={(page - 1) * PAGE_SIZE}
                    onRowClick={drawer.open}
                    activeRowKey={drawer.entry?.id}
                />
            )}
            {!isLoading && !isError && (data?.rows.length ?? 0) > 0 && (
                <Pagination page={page} totalPages={totalPagesFor(data?.total ?? 0)} onPageChange={setPage} className="mt-4" />
            )}
            <SecurityDetailsDrawer
                entry={drawer.entry}
                onClose={drawer.close}
                {...drawer.drawerProps}
                language={language}
                onFilterIp={(ip) => {
                    setIpAddress(ip);
                    drawer.close();
                }}
                onFilterEvent={(eventType) => {
                    setEventType(eventType);
                    drawer.close();
                }}
            />
        </>
    );
};

export default MySecurityLogSection;
