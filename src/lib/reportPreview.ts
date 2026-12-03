/**
 * Size of the in-window report preview. The preview used to refuse any case over 2,500 records or
 * 400 media files ("too large to preview"). It now builds the first cards instead (tagged exhibits
 * first) and says so at the top. Exports are built outside the window and are never cut down.
 */
export const REPORT_PREVIEW_LIMIT = { maxCards: 1500, maxMedia: 300 } as const;
