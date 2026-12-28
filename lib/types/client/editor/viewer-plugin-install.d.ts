/**
 * One-click install/enable for a recommended viewer plugin through the Host's
 * plugin manager Remote — the same service the host Plugins page uses.
 *
 * The plugin catalog's `install` field is still the source of the copyable
 * terminal command; `installSpec` is the part after `dsh plugin add` that the
 * host manager accepts directly. A bundle that is already installed but
 * disabled is only enabled; a fresh install enables the bundle as it lands.
 * Outcomes stay honest about activation:
 * - `reload-required`: the bundle is installed and selected; this browser page
 *   needs a reload to load the newly installed client entry;
 * - `restart-required`: the Host reports a restart-only composition;
 * - `unavailable`: this Host exposes no plugin manager Remote (or the entry
 *   carries no install spec), so the caller must fall back to the command;
 * - `failed`: the Host refused or the operation failed, with its code/message.
 *
 * The plugin manager Remote is optional and accessed structurally: the plugin
 * never imports the Remote package, and a host without it keeps working.
 */
import type { Context } from '../../shared/context-types.ts';
import type { PluginEntry } from '../shell/plugins-shared.ts';
/** What the recommendation card should tell the user after one attempt. */
export type ViewerPluginInstallResult = {
    readonly kind: 'reload-required';
}
/** Installed/enabled; the Host needs an application restart. */
 | {
    readonly kind: 'restart-required';
}
/** No in-app plugin manager or no install spec: copy the command instead. */
 | {
    readonly kind: 'unavailable';
}
/** Nothing usable happened; the message is the Host's code/message. */
 | {
    readonly kind: 'failed';
    readonly message: string;
};
/**
 * Whether the recommendation row can offer the in-app Install action instead
 * of the copy-command fallback.
 */
export declare function viewerPluginInstallAvailable(ctx: Context, entry: PluginEntry): boolean;
/**
 * Install or enable one recommended viewer plugin.
 * @param ctx - client context carrying the optional plugin-manager Remote.
 * @param entry - matching viewer catalog entry (needs `installSpec`).
 * @returns the activation outcome the caller renders, never a thrown error.
 */
export declare function ensureViewerPlugin(ctx: Context, entry: PluginEntry): Promise<ViewerPluginInstallResult>;
