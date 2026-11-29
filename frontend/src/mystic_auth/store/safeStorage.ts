// A browser that blocks site data throws on any localStorage access. These
// preferences are optional, so a failure just means they are not remembered.
export function readStored(key: string): string | null {
    try {
        return window.localStorage.getItem(key);
    } catch {
        return null;
    }
}

/** A null value removes the key. */
export function writeStored(key: string, value: string | null): void {
    try {
        if (value === null) window.localStorage.removeItem(key);
        else window.localStorage.setItem(key, value);
    } catch {
        // Not remembered; the setting still applies for this page load.
    }
}
