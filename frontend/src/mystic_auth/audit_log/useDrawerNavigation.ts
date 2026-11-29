import { useState } from "react";

import { PAGE_SIZE } from "./auditLogListConfig";

interface DrawerPageData<T> {
    rows: T[];
    total: number;
}

interface DrawerState<T> {
    /** Position in the whole filtered result, 0-based. */
    index: number;
    entry: T;
    /** True after Prev/Next crossed a page, until that page's row arrives. */
    awaitingPage: boolean;
}

/**
 * Which log row the details drawer shows, and Prev/Next across pages. The drawer
 * holds on to its row: new events shift every row's position, so reading by
 * position on each refresh would swap the event someone is reading.
 */
export function useDrawerNavigation<T extends { id: number }>(
    data: DrawerPageData<T> | undefined,
    page: number,
    setPage: (page: number) => void,
    /** False while `data` is still the previous page's rows. */
    isCurrentData: boolean,
) {
    const [state, setState] = useState<DrawerState<T> | null>(null);
    const pageOf = (index: number) => Math.floor(index / PAGE_SIZE) + 1;

    if (state?.awaitingPage && isCurrentData && pageOf(state.index) === page) {
        const arrived = data?.rows[state.index % PAGE_SIZE];
        if (arrived) setState({ ...state, entry: arrived, awaitingPage: false });
    }

    const move = (step: 1 | -1) => {
        if (!state || state.awaitingPage || !data) return;
        const index = state.index + step;
        if (index < 0 || index >= data.total) return;
        if (pageOf(index) !== page) {
            setState({ ...state, index, awaitingPage: true });
            setPage(pageOf(index));
        } else {
            setState({ index, entry: data.rows[index % PAGE_SIZE] ?? state.entry, awaitingPage: false });
        }
    };
    const canMove = !!state && !state.awaitingPage && !!data;

    return {
        entry: state?.entry ?? null,
        open: (row: T) => {
            const rowIndex = data?.rows.findIndex((candidate) => candidate.id === row.id) ?? -1;
            if (rowIndex < 0) return;
            setState({ index: (page - 1) * PAGE_SIZE + rowIndex, entry: row, awaitingPage: false });
        },
        close: () => setState(null),
        drawerProps: {
            index: state ? state.index + 1 : undefined,
            total: data?.total,
            onPrevious: () => move(-1),
            onNext: () => move(1),
            canGoPrevious: canMove && state.index > 0,
            canGoNext: canMove && state.index < data.total - 1,
        },
    };
}
