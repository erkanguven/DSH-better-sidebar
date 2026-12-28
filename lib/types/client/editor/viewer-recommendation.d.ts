/**
 * The lower-left recommendation card shown while an unsupported file (no
 * viewer can render its bytes) is open: matching viewer plugins from the
 * catalog with a one-click Install action through the host plugin manager.
 *
 * Positioned inside the editor host's main pane (see `.editorMain`), this is
 * deliberately an in-pane recommendation rather than a modal, toast or
 * settings redirect. Each row follows VS Code's extension list footer: name,
 * a single-line ellipsized description, and a footer whose action sits on the
 * last line at the right. No generic icon is shown in this compact card. A
 * close button in the top-right corner dismisses the prompt. When this Host
 * has no plugin manager Remote, the same card degrades honestly to the
 * copyable terminal command.
 */
import type { Context } from '../../shared/context-types.ts';
/** Props of {@link ViewerRecommendationCard}. */
export interface ViewerRecommendationCardProps {
    readonly ctx: Context;
    readonly path: string;
    /** Test seam for the post-install reload action; defaults to a page reload. */
    readonly onReload?: () => void;
}
/**
 * Matching viewer recommendations for one unsupported file path, or nothing
 * when the catalog has no viewer for its type.
 */
export declare function ViewerRecommendationCard(props: ViewerRecommendationCardProps): import("react").JSX.Element | null;
