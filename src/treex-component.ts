import { getCurrentSystemMessage } from "@earendil-works/pi-ai";
import { buildSessionProjection, calculateContextTokens, estimateTokens } from "@earendil-works/pi-coding-agent";
import {
	Key,
	getKeybindings,
	matchesKey,
	truncateToWidth,
	visibleWidth,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";

const DETAIL_BODY_LINES = 3;
const COMPACT_TERMINAL_HEIGHT = 40;
const NARROW_TERMINAL_MAX_WIDTH = 50;
const DESKTOP_DETAIL_ROWS = DETAIL_BODY_LINES + 2;
const EXPANDED_DETAIL_CHROME_LINES = 4;
const EXPANDED_DETAIL_MIN_LINES = EXPANDED_DETAIL_CHROME_LINES + DETAIL_BODY_LINES;
const EXPANDED_DETAIL_PREFERRED_TREE_ROWS = 12;
const EXPANDED_DETAIL_COLLAPSE_HINT = "Esc/^r collapse";
const CURRENT_ROW_MARKER = "◆";
const METADATA_SEPARATOR = " · ";
const METADATA_GROUP_SEPARATOR = "  │  ";
const REVIEW_DETAIL_KEY = Key.ctrl("r");
const TRUNCATED_DETAIL_HINT = "… ^r full";
const FILTER_LABELS = {
	"no-tools": "[no-tools]",
	"user-only": "[user]",
	"labeled-only": "[labeled]",
	all: "[all]",
};
const THEME_KEY = Symbol.for("@earendil-works/pi-coding-agent:theme");
const SHOW_SELECTOR_PATCH = Symbol.for("pi-treex:show-selector-patch");
const ESCAPE_CODE = 27;
const BELL_CODE = 7;
const OSC133_PREFIX = `${String.fromCharCode(ESCAPE_CODE)}]133;`;
const DETAIL_CACHE_MAX_ENTRIES = 64;

function isCompactTerminal(rows) {
	return rows < COMPACT_TERMINAL_HEIGHT;
}

function getTheme() {
	return globalThis[THEME_KEY];
}

function normalizeDetail(text) {
	return String(text ?? "")
		.replace(/\r/g, "")
		.replace(/\t/g, "    ")
		.trim();
}

function isAnsiFinalByte(char) {
	const code = char.charCodeAt(0);
	return code >= 0x40 && code <= 0x7e;
}

function getAnsiSequenceLength(text, startIndex) {
	if (text.charCodeAt(startIndex) !== ESCAPE_CODE) return 0;

	const marker = text[startIndex + 1];
	if (marker === "[") {
		let index = startIndex + 2;
		while (index < text.length && !isAnsiFinalByte(text[index])) {
			index++;
		}
		return index < text.length ? index - startIndex + 1 : 0;
	}

	if (marker !== "]" && marker !== "_") return 0;

	let index = startIndex + 2;
	while (index < text.length) {
		if (text.charCodeAt(index) === BELL_CODE) return index - startIndex + 1;
		if (text.charCodeAt(index) === ESCAPE_CODE && text[index + 1] === "\\") return index - startIndex + 2;
		index++;
	}
	return 0;
}

function stripAnsi(text) {
	let result = "";
	for (let index = 0; index < text.length; ) {
		const ansiLength = getAnsiSequenceLength(text, index);
		if (ansiLength) {
			index += ansiLength;
		} else {
			result += text[index];
			index++;
		}
	}
	return result;
}

function stripOsc133(line) {
	if (!line.includes(OSC133_PREFIX)) return line;
	let result = "";
	for (let index = 0; index < line.length; ) {
		if (line.startsWith(OSC133_PREFIX, index)) {
			const ansiLength = getAnsiSequenceLength(line, index);
			if (ansiLength) {
				index += ansiLength;
				continue;
			}
		}
		result += line[index];
		index++;
	}
	return result;
}

function hasVisibleText(line) {
	return visibleWidth(stripAnsi(line).trim()) > 0;
}

function stringifyJson(value, spacing = 0) {
	try {
		return JSON.stringify(value, null, spacing) ?? "";
	} catch {
		return String(value);
	}
}

function formatCustomEntryData(data) {
	return typeof data === "string" ? normalizeDetail(data) : stringifyJson(data, 2);
}

function formatAgo(value, singular, plural = `${singular}S`) {
	return `${value} ${value === 1 ? singular : plural} AGO`;
}

function formatRelativeTime(timestamp) {
	if (timestamp == null) return "UNKNOWN TIME";
	const then = new Date(timestamp).getTime();
	if (!Number.isFinite(then)) return "UNKNOWN TIME";

	const diffMinutes = Math.floor(Math.max(0, Date.now() - then) / 60000);
	if (diffMinutes < 1) return "JUST NOW";
	if (diffMinutes < 60) return formatAgo(diffMinutes, "MIN");

	const diffHours = Math.floor(diffMinutes / 60);
	if (diffHours < 24) return formatAgo(diffHours, "HR");

	const diffDays = Math.floor(diffHours / 24);
	if (diffDays < 30) return formatAgo(diffDays, "DAY");

	const diffMonths = Math.floor(diffDays / 30);
	if (diffMonths < 12) return formatAgo(diffMonths, "MO");

	return formatAgo(Math.floor(diffMonths / 12), "YR");
}

function fitLine(line, width) {
	return truncateToWidth(line, width, "...", true);
}

function getDisplayIndent(treeList, flatNode) {
	return treeList.multipleRoots ? Math.max(0, flatNode.indent - 1) : flatNode.indent;
}

function getDisplayDepth(treeList, flatNode) {
	return getDisplayIndent(treeList, flatNode) + 1;
}

function getVisibleWindow(treeList) {
	if (treeList.filteredNodes.length === 0) {
		return { startIndex: 0, endIndex: 0 };
	}

	const startIndex = Math.max(
		0,
		Math.min(
			treeList.selectedIndex - Math.floor(treeList.maxVisibleLines / 2),
			treeList.filteredNodes.length - treeList.maxVisibleLines,
		),
	);

	return {
		startIndex,
		endIndex: Math.min(startIndex + treeList.maxVisibleLines, treeList.filteredNodes.length),
	};
}

function getStickyLeftState(treeList, width) {
	const { startIndex, endIndex } = getVisibleWindow(treeList);
	if (startIndex === endIndex) {
		return {
			startIndex,
			endIndex,
			stickyLeftShift: 0,
			stickyLeftDepth: null,
		};
	}

	let minVisibleDisplayIndent = Number.POSITIVE_INFINITY;
	let hasConnectorAtMinIndent = false;
	for (let index = startIndex; index < endIndex; index++) {
		const flatNode = treeList.filteredNodes[index];
		const displayIndent = getDisplayIndent(treeList, flatNode);
		const showsConnector = Boolean(flatNode.showConnector && !flatNode.isVirtualRootChild);
		if (displayIndent < minVisibleDisplayIndent) {
			minVisibleDisplayIndent = displayIndent;
			hasConnectorAtMinIndent = showsConnector;
		} else if (displayIndent === minVisibleDisplayIndent && showsConnector) {
			hasConnectorAtMinIndent = true;
		}
	}

	// On phone-sized terminals, the cursor and path marker provide enough left-side
	// structure without retaining a full three-cell indentation level, unless a row
	// at the minimum visible indent needs that level for its connector/fold marker.
	const retainedIndent = width <= NARROW_TERMINAL_MAX_WIDTH && !hasConnectorAtMinIndent ? 0 : 1;
	const stickyLeftShift = Math.max(0, minVisibleDisplayIndent - retainedIndent);

	return {
		startIndex,
		endIndex,
		stickyLeftShift,
		stickyLeftDepth: stickyLeftShift > 0 ? minVisibleDisplayIndent + 1 : null,
	};
}

function shiftGutters(gutters, stickyLeftShift) {
	if (stickyLeftShift === 0) return gutters;
	return gutters
		.map((gutter) => ({ ...gutter, position: gutter.position - stickyLeftShift }))
		.filter((gutter) => gutter.position >= 0);
}

function getLeadingAnsiLength(line) {
	let length = 0;
	while (length < line.length) {
		const ansiLength = getAnsiSequenceLength(line, length);
		if (!ansiLength) break;
		length += ansiLength;
	}
	return length;
}

function replaceCursorSlot(line, replacement) {
	const prefixLength = getLeadingAnsiLength(line);
	// Native tree rows start with a 2-cell cursor slot ("› " or "  "), possibly after ANSI styling.
	return `${line.slice(0, prefixLength)}${replacement}${line.slice(prefixLength + 2)}`;
}

function findFoldedCurrentIndex(treeList) {
	if (treeList.foldedNodes.size === 0) return -1;

	const parentById = new Map();
	for (const flatNode of treeList.flatNodes) {
		parentById.set(flatNode.node.entry.id, flatNode.node.entry.parentId ?? null);
	}

	let currentId = parentById.get(treeList.currentLeafId) ?? null;
	let foldedAncestorId = null;
	while (currentId !== null) {
		if (treeList.foldedNodes.has(currentId)) {
			foldedAncestorId = currentId;
		}
		currentId = parentById.get(currentId) ?? null;
	}

	if (!foldedAncestorId) return -1;
	return treeList.filteredNodes.findIndex((node) => node.node.entry.id === foldedAncestorId);
}

function markCurrentLine(treeList, lines, width) {
	if (!treeList.currentLeafId || width < 2) return lines;

	const { startIndex, endIndex } = getVisibleWindow(treeList);
	let currentIndex = treeList.filteredNodes.findIndex((node) => node.node.entry.id === treeList.currentLeafId);
	if (currentIndex === -1) {
		currentIndex = findFoldedCurrentIndex(treeList);
	}
	if (currentIndex < startIndex || currentIndex >= endIndex) return lines;

	const targetIndex = currentIndex - startIndex;
	if (targetIndex < 0 || targetIndex >= lines.length) return lines;

	const theme = getTheme();
	const marker = `${theme.bold(theme.fg("accent", CURRENT_ROW_MARKER))} `;
	lines[targetIndex] = truncateToWidth(replaceCursorSlot(lines[targetIndex], marker), width, "");
	return lines;
}

function renderWithStickyLeft(treeList, width, originalRender) {
	const { startIndex, endIndex, stickyLeftShift } = getStickyLeftState(treeList, width);
	if (stickyLeftShift === 0) {
		return originalRender(width);
	}

	const originalNodes = [];
	for (let index = startIndex; index < endIndex; index++) {
		const flatNode = treeList.filteredNodes[index];
		const shiftedIndent = Math.max(0, getDisplayIndent(treeList, flatNode) - stickyLeftShift);

		originalNodes.push({
			flatNode,
			indent: flatNode.indent,
			gutters: flatNode.gutters,
		});

		flatNode.indent = treeList.multipleRoots ? shiftedIndent + 1 : shiftedIndent;
		flatNode.gutters = shiftGutters(flatNode.gutters, stickyLeftShift);
	}

	try {
		return originalRender(width);
	} finally {
		for (const originalNode of originalNodes) {
			originalNode.flatNode.indent = originalNode.indent;
			originalNode.flatNode.gutters = originalNode.gutters;
		}
	}
}

function patchTreeListRender(treeList, terminal) {
	if (treeList.__treexStickyLeftPatched) return;

	const originalRender = treeList.render.bind(treeList);
	const originalDisplayText = treeList.getEntryDisplayText.bind(treeList);
	treeList.__treexStickyLeftPatched = true;

	// Shorten role labels before native clipping so message text gains the columns.
	treeList.getEntryDisplayText = function getCompactEntryDisplayText(node, isSelected) {
		const text = originalDisplayText(node, isSelected);
		if (!isCompactTerminal(terminal.rows) || node.entry.type !== "message") return text;
		const role = node.entry.message.role;
		if (role !== "user" && role !== "assistant") return text;
		const theme = getTheme();
		const color = role === "user" ? "accent" : "success";
		return text.replace(theme.fg(color, `${role}: `), theme.fg(color, `${role === "user" ? "u" : "a"}: `));
	};

	treeList.render = function renderStickyLeft(width) {
		const activePathIds = this.activePathIds;
		// Keep the cursor/current-point gutter, but reclaim the path-dot columns.
		if (isCompactTerminal(terminal.rows)) this.activePathIds = new Set();
		try {
			const lines = renderWithStickyLeft(this, width, originalRender);
			if (lines.length > 0) lines.pop();
			return markCurrentLine(this, lines, width);
		} finally {
			this.activePathIds = activePathIds;
		}
	};
}

function formatToolCallVerbose(name, args) {
	const json = stringifyJson(args, 2);
	return json ? `${name}\n${json}` : name;
}

function extractDetailContent(treeList, content, options = {}) {
	const { includeToolCalls = false, verboseToolCalls = false } = options;

	if (typeof content === "string") {
		return normalizeDetail(content);
	}

	if (!Array.isArray(content)) return "";

	const parts = [];
	for (const block of content) {
		if (!block || typeof block !== "object") continue;

		if (block.type === "text") {
			parts.push(normalizeDetail(block.text));
			continue;
		}

		if (block.type === "toolCall" && includeToolCalls) {
			parts.push(
				verboseToolCalls
					? formatToolCallVerbose(block.name, block.arguments)
					: treeList.formatToolCall(block.name, block.arguments),
			);
			continue;
		}

		if (block.type === "image") {
			parts.push("[image]");
		}
	}

	return parts.filter(Boolean).join("\n\n");
}

function describeEntry(treeList, node) {
	const entry = node.entry;

	switch (entry.type) {
		case "message": {
			const message = entry.message;

			if (message.role === "user") {
				return {
					kind: "USER",
					full: extractDetailContent(treeList, message.content, { includeToolCalls: true }) || "(empty)",
				};
			}

			if (message.role === "assistant") {
				return {
					kind: "ASSISTANT",
					full:
						extractDetailContent(treeList, message.content, { includeToolCalls: true, verboseToolCalls: true }) ||
						message.errorMessage ||
						(message.stopReason === "aborted" ? "(aborted)" : "(no content)"),
				};
			}

			if (message.role === "toolResult") {
				return {
					kind: "TOOL RESULT",
					toolName: message.toolName,
				};
			}

			if (message.role === "bashExecution") {
				return {
					kind: "BASH",
					full: normalizeDetail(message.command ?? "") || "(empty)",
					toolName: "bash",
				};
			}

			if (message.role === "system") {
				const parts = [];
				const content = extractDetailContent(treeList, message.content);
				if (content) parts.push(content);
				if (message.sections && typeof message.sections === "object") {
					for (const [name, value] of Object.entries(message.sections)) {
						const sectionText = normalizeDetail(value);
						if (sectionText) parts.push(`[${name}]\n${sectionText}`);
					}
				}
				return {
					kind: "SYSTEM",
					full: parts.join("\n\n") || "[system]",
				};
			}

			return {
				kind: String(message.role ?? "MESSAGE").toUpperCase(),
				full: `[${message.role ?? "message"}]`,
			};
		}

		case "custom_message":
			return {
				kind: entry.customType ? `${entry.customType}`.toUpperCase() : "CUSTOM MESSAGE",
				full: extractDetailContent(treeList, entry.content, { includeToolCalls: true }) || "(empty)",
			};

		case "compaction": {
			const tokenCount = Math.round((entry.tokensBefore ?? 0) / 1000);
			const fallback = `[compaction: ${tokenCount}k tokens]`;
			return {
				kind: "COMPACTION",
				full: normalizeDetail(entry.summary ?? fallback) || fallback,
			};
		}

		case "branch_summary":
			return {
				kind: "BRANCH SUMMARY",
				full: normalizeDetail(entry.summary ?? "") || "(empty)",
			};

		case "model_change":
			return {
				kind: "MODEL",
				full: `[model: ${entry.modelId}]`,
			};

		case "thinking_level_change":
			return {
				kind: "THINKING",
				full: `[thinking: ${entry.thinkingLevel}]`,
			};

		case "context_edit": {
			if (!entry.replacement) {
				return { kind: "CONTEXT EDIT", full: `Omit from model context: ${entry.targetId}` };
			}

			const content = extractDetailContent(treeList, entry.replacement.content, {
				includeToolCalls: true,
				verboseToolCalls: true,
			});
			return {
				kind: "CONTEXT EDIT",
				full: content
					? `Replace in model context: ${entry.targetId}\n\n${content}`
					: `Replace in model context: ${entry.targetId}`,
			};
		}

		case "custom":
			return {
				kind: entry.customType ? `${entry.customType}`.toUpperCase() : "CUSTOM",
				full: entry.data === undefined ? `[custom: ${entry.customType}]` : formatCustomEntryData(entry.data),
			};

		case "label":
			return {
				kind: "LABEL",
				full: entry.label ?? "(cleared)",
			};

		case "session_info":
			return {
				kind: "SESSION TITLE",
				full: entry.name ?? "(empty)",
			};

		default:
			return {
				kind: "ENTRY",
				full: "[entry]",
			};
	}
}

function calculateTreeDetailLayout(terminalRows, detailExpanded, selectorChromeLines, visibleTreeEntryCount) {
	if (detailExpanded) {
		const availableRows = Math.max(1, terminalRows - selectorChromeLines);
		const maxTreeRows = Math.min(
			EXPANDED_DETAIL_PREFERRED_TREE_ROWS,
			Math.max(1, availableRows - EXPANDED_DETAIL_MIN_LINES),
		);
		const treeRows =
			visibleTreeEntryCount == null ? maxTreeRows : Math.min(maxTreeRows, Math.max(1, visibleTreeEntryCount));
		const detailBodyRows = Math.max(1, availableRows - treeRows - EXPANDED_DETAIL_CHROME_LINES);

		return { treeRows, detailBodyRows };
	}

	const compact = isCompactTerminal(terminalRows);
	const detailRows = compact ? DETAIL_BODY_LINES : DESKTOP_DETAIL_ROWS;
	const availableTreeRows = Math.max(1, terminalRows - selectorChromeLines - detailRows);
	const preferredTreeRows = compact
		? availableTreeRows
		: Math.max(5, Math.floor(terminalRows / 2) - DESKTOP_DETAIL_ROWS);
	return {
		treeRows: Math.min(preferredTreeRows, availableTreeRows),
		detailBodyRows: DETAIL_BODY_LINES,
	};
}

function getRenderedTreeLineCount(treeList) {
	const { startIndex, endIndex } = getVisibleWindow(treeList);
	// The native tree renders a single "No entries found" row when the window is empty.
	if (startIndex === endIndex) return 1;
	return endIndex - startIndex;
}

// Detail pane context helpers
function getDetailContextUsage(session, entry) {
	const branchEntries = session.sessionManager.getBranch(entry.id);
	const projection = buildSessionProjection(session.sessionManager.getEntries(), entry.id);
	const modelIdentity = projection.model ?? findLastAssistantModel(branchEntries);
	if (!modelIdentity) return null;

	const contextWindow = session.modelRuntime.getModel(modelIdentity.provider, modelIdentity.modelId)?.contextWindow;
	if (!contextWindow) return null;

	const tokens = getProjectedContextTokens(projection, branchEntries);
	return {
		percent: tokens === null ? null : (tokens / contextWindow) * 100,
		contextWindow,
	};
}

function findLastAssistantModel(branchEntries) {
	for (let index = branchEntries.length - 1; index >= 0; index--) {
		const entry = branchEntries[index];
		if (entry.type !== "message" || entry.message.role !== "assistant") continue;
		if (!entry.message.provider || !entry.message.model) continue;
		return {
			provider: entry.message.provider,
			modelId: entry.message.model,
		};
	}

	return null;
}

function isUsableAssistant(message) {
	return (
		message.role === "assistant" &&
		message.stopReason !== "aborted" &&
		message.stopReason !== "error" &&
		message.usage &&
		calculateContextTokens(message.usage) > 0
	);
}

function getProjectedContextTokens(projection, branchEntries) {
	let usageEntryId = null;
	let tokens = 0;
	// Only projected messages count: an omitted assistant cannot supply usage.
	for (const { sourceEntry, messages } of projection.entries) {
		for (const message of messages) {
			if (isUsableAssistant(message)) {
				usageEntryId = sourceEntry.id;
				tokens = calculateContextTokens(message.usage);
			} else {
				tokens += estimateTokens(message);
			}
		}
	}

	const usageIndex = branchEntries.findIndex((entry) => entry.id === usageEntryId);
	const compactionIndex = branchEntries.findLastIndex((entry) => entry.type === "compaction");
	// Match Pi's footer: compaction leaves usage unknown until a surviving response.
	if (compactionIndex > usageIndex) return null;

	const editIndex = branchEntries.findLastIndex((entry) => entry.type === "context_edit");
	if (usageIndex > editIndex) return tokens;

	// No usable response, or an edit changed context after its usage was recorded.
	return estimateProjectionMessages(projection.messages);
}

function estimateProjectionMessages(messages) {
	// System entries are deltas; estimate their resolved state rather than counting
	// superseded sections and tool definitions multiple times.
	const system = getCurrentSystemMessage(messages);
	let tokens = system ? estimateTokens(system) : 0;
	for (const message of messages) {
		if (message.role !== "system") tokens += estimateTokens(message);
	}
	return tokens;
}

function formatShortTokenCount(count) {
	if (count < 1000) return count.toString();
	if (count < 10000) return `${(count / 1000).toFixed(1)}k`;
	if (count < 1000000) return `${Math.round(count / 1000)}k`;
	if (count < 10000000) return `${(count / 1000000).toFixed(1)}M`;
	return `${Math.round(count / 1000000)}M`;
}

function formatDetailContextUsage(theme, contextUsage) {
	if (!contextUsage) return null;

	const display =
		contextUsage.percent === null
			? `?/${formatShortTokenCount(contextUsage.contextWindow)}`
			: `${contextUsage.percent.toFixed(1)}%/${formatShortTokenCount(contextUsage.contextWindow)}`;

	if (contextUsage.percent === null) {
		return theme.fg("muted", display);
	}
	if (contextUsage.percent > 90) {
		return theme.fg("error", display);
	}
	if (contextUsage.percent > 70) {
		return theme.fg("warning", display);
	}
	return theme.fg("muted", display);
}

function getCurrentDirection(treeList, selected) {
	if (!treeList.currentLeafId || selected.node.entry.id === treeList.currentLeafId) return null;

	const currentFlatIndex = treeList.flatNodes.findIndex((node) => node.node.entry.id === treeList.currentLeafId);
	const selectedFlatIndex = treeList.flatNodes.findIndex((node) => node.node.entry.id === selected.node.entry.id);
	if (currentFlatIndex === -1 || selectedFlatIndex === -1) return null;
	return currentFlatIndex < selectedFlatIndex ? "up" : "down";
}

function getCurrentPositionPart(treeList, selected, theme) {
	if (selected.node.entry.id === treeList.currentLeafId) {
		return theme.fg("accent", "CURRENT");
	}

	const currentDirection = getCurrentDirection(treeList, selected);
	if (!currentDirection) return null;

	return theme.bold(theme.fg("accent", currentDirection === "up" ? "↑ CURRENT" : "↓ CURRENT"));
}

function formatCompactKey(key) {
	return key
		.replace(/ctrl\+/g, "^")
		.replace(/alt\+/g, "⌥")
		.replace(/shift\+/g, "⇧")
		.toLowerCase();
}

function getTreeFilterParts(treeList, theme) {
	const filterLabel = FILTER_LABELS[treeList.filterMode];
	const labels = filterLabel ? [filterLabel] : [];

	if (treeList.showLabelTimestamps) {
		labels.push("[+label time]");
	}

	return labels.map((label) => theme.fg("muted", label));
}

function joinMetadataParts(theme, parts) {
	return parts.filter(Boolean).join(theme.fg("muted", METADATA_SEPARATOR));
}

function getTreeSelector(result) {
	if (typeof result?.focus?.getTreeList === "function") return result.focus;
	if (typeof result?.component?.getTreeList === "function") return result.component;
	return null;
}

function isToolResultEntry(entry) {
	return entry.type === "message" && entry.message.role === "toolResult";
}

function compactDetailLines(lines) {
	return lines.filter(hasVisibleText);
}

function removeSharedPrefix(baseLines, lines) {
	let index = 0;
	while (
		index < baseLines.length &&
		index < lines.length &&
		stripAnsi(lines[index]).trimEnd() === stripAnsi(baseLines[index]).trimEnd()
	) {
		index++;
	}
	return lines.slice(index);
}

function appendTruncatedDetailHint(line, width, theme) {
	const hintWidth = visibleWidth(TRUNCATED_DETAIL_HINT);
	const hint = theme.fg("muted", TRUNCATED_DETAIL_HINT);

	if (width <= hintWidth) {
		return truncateToWidth(hint, width);
	}

	return truncateToWidth(line, Math.max(1, width - hintWidth), "") + hint;
}

function getDetailBodyLines(lines, width, theme) {
	const bodyLines = lines.slice(0, DETAIL_BODY_LINES);

	if (lines.length > DETAIL_BODY_LINES) {
		const lastLineIndex = bodyLines.length - 1;
		bodyLines[lastLineIndex] = appendTruncatedDetailHint(bodyLines[lastLineIndex], width, theme);
	}

	while (bodyLines.length < DETAIL_BODY_LINES) {
		bodyLines.push("");
	}

	return bodyLines;
}

function formatFullDetailTitle(info) {
	if (info.kind === "USER" || info.kind === "ASSISTANT") {
		return `FULL ${info.kind} MESSAGE`;
	}

	const titleParts = [`FULL ${info.kind}`];
	if (info.toolName) titleParts.push(String(info.toolName).toUpperCase());
	return titleParts.join(" · ");
}

function renderComponentLines(component, width) {
	return component.render(width).map(stripOsc133);
}

function renderCompactComponentLines(component, width) {
	return compactDetailLines(renderComponentLines(component, width));
}

function renderPlainTextLines(text, width) {
	return wrapTextWithAnsi(normalizeDetail(text) || "(no text)", width);
}

function renderCompactPlainTextLines(text, width) {
	return compactDetailLines(renderPlainTextLines(text, width));
}

function removeNativeTreeTrailingSpacer(lines) {
	const result = [...lines];
	if (result.length >= 2 && !hasVisibleText(result[result.length - 2])) {
		result.splice(-2, 1);
	}
	return result;
}

function createSilentUi(ui) {
	if (!ui || typeof ui !== "object") {
		return { requestRender: () => {}, requestImmediateRender: () => {} };
	}
	return Object.create(ui, {
		requestRender: { value: () => {} },
		requestImmediateRender: { value: () => {} },
	});
}

class ExpandedDetailPane {
	constructor() {
		this.expanded = false;
		this.scrollOffset = 0;
		this.bodyHeight = DETAIL_BODY_LINES;
		this.lastMaxOffset = 0;
		this.hasRendered = false;
	}

	toggle() {
		if (this.expanded) {
			this.collapse();
		} else {
			this.expanded = true;
			this.scrollOffset = 0;
			this.lastMaxOffset = 0;
			this.hasRendered = false;
		}
	}

	collapse() {
		this.expanded = false;
		this.scrollOffset = 0;
		this.lastMaxOffset = 0;
		this.hasRendered = false;
	}

	handleInput(keyData) {
		const kb = getKeybindings();
		if (
			kb.matches(keyData, "tui.select.cancel") ||
			matchesKey(keyData, Key.escape) ||
			matchesKey(keyData, Key.ctrl("c"))
		) {
			this.collapse();
			return;
		}
		if (kb.matches(keyData, "tui.select.up") || matchesKey(keyData, Key.up)) {
			const base = this.hasRendered ? Math.min(this.scrollOffset, this.lastMaxOffset) : this.scrollOffset;
			this.scrollOffset = Math.max(0, base - 1);
			return;
		}
		if (kb.matches(keyData, "tui.select.down") || matchesKey(keyData, Key.down)) {
			this.scrollOffset++;
			return;
		}
		if (kb.matches(keyData, "tui.select.pageUp") || matchesKey(keyData, Key.pageUp) || matchesKey(keyData, Key.left)) {
			const base = this.hasRendered ? Math.min(this.scrollOffset, this.lastMaxOffset) : this.scrollOffset;
			this.scrollOffset = Math.max(0, base - this.bodyHeight);
			return;
		}
		if (
			kb.matches(keyData, "tui.select.pageDown") ||
			matchesKey(keyData, Key.pageDown) ||
			matchesKey(keyData, Key.right)
		) {
			this.scrollOffset += this.bodyHeight;
			return;
		}
		if (matchesKey(keyData, Key.home)) {
			this.scrollOffset = 0;
			return;
		}
		if (matchesKey(keyData, Key.end)) {
			this.scrollOffset = this.hasRendered ? this.lastMaxOffset : Number.POSITIVE_INFINITY;
		}
	}

	renderEmpty(theme, width) {
		this.hasRendered = true;
		this.lastMaxOffset = 0;
		this.scrollOffset = 0;
		return [
			fitLine(theme.fg("muted", "NO SELECTION"), width),
			fitLine(theme.fg("border", "─".repeat(width)), width),
			...Array.from({ length: this.bodyHeight }, () => fitLine("", width)),
			fitLine(theme.fg("muted", EXPANDED_DETAIL_COLLAPSE_HINT), width),
			fitLine(theme.fg("border", "─".repeat(width)), width),
		];
	}

	render(theme, width, title, contentLines) {
		const lines = contentLines.length ? contentLines : [theme.fg("muted", "(no text)")];
		const maxOffset = Math.max(0, lines.length - this.bodyHeight);
		this.hasRendered = true;
		this.lastMaxOffset = maxOffset;
		this.scrollOffset = Math.min(Math.max(0, this.scrollOffset), maxOffset);

		const visibleLines = lines.slice(this.scrollOffset, this.scrollOffset + this.bodyHeight);
		while (visibleLines.length < this.bodyHeight) {
			visibleLines.push("");
		}

		const firstVisibleLine = Math.min(lines.length, this.scrollOffset + 1);
		const lastVisibleLine = Math.min(lines.length, this.scrollOffset + this.bodyHeight);
		const percent = lines.length <= this.bodyHeight ? 100 : Math.round((lastVisibleLine / lines.length) * 100);
		const footerParts = [
			EXPANDED_DETAIL_COLLAPSE_HINT,
			`${firstVisibleLine}-${lastVisibleLine}/${lines.length}`,
			`${percent}%`,
			"↑↓ scroll",
			"←/→ page",
			"Home/End",
		];

		return [
			fitLine(theme.bold(title), width),
			fitLine(theme.fg("border", "─".repeat(width)), width),
			...visibleLines.map((line) => fitLine(line, width)),
			fitLine(theme.fg("muted", footerParts.join(METADATA_SEPARATOR)), width),
			fitLine(theme.fg("border", "─".repeat(width)), width),
		];
	}
}

class DetailContentRenderer {
	constructor(mode, treeList, components) {
		this.mode = mode;
		this.treeList = treeList;
		this.silentUi = createSilentUi(mode.ui);
		this.components = components;
		this.cache = new Map();
	}

	invalidate() {
		this.cache.clear();
	}

	getMarkdownTransformers() {
		return this.mode.getMarkdownTransformers?.() ?? [];
	}

	getCachedLines(cacheKey, compute) {
		const cached = this.cache.get(cacheKey);
		if (cached) return cached;

		const lines = compute();
		if (this.cache.size >= DETAIL_CACHE_MAX_ENTRIES) {
			const oldestKey = this.cache.keys().next().value;
			if (oldestKey !== undefined) this.cache.delete(oldestKey);
		}
		this.cache.set(cacheKey, lines);
		return lines;
	}

	createToolExecutionComponent(entry) {
		const message = entry.message;
		const toolCall = this.treeList.toolCallMap.get(message.toolCallId);
		return new this.components.toolExecutionComponent(
			message.toolName,
			message.toolCallId,
			toolCall?.arguments ?? {},
			{ showImages: false, outputPad: this.mode.outputPad },
			this.mode.getRegisteredToolDefinition(message.toolName),
			this.silentUi,
			this.mode.sessionManager.getCwd(),
		);
	}

	createUserMessageComponent(entry) {
		const text = this.mode.getUserMessageText(entry.message);
		return new this.components.userMessageComponent(
			text,
			this.mode.getMarkdownThemeWithSettings(),
			this.mode.outputPad,
			this.getMarkdownTransformers(),
			entry.id,
			entry.timestamp,
		);
	}

	createAssistantMessageComponent(entry) {
		return new this.components.assistantMessageComponent(
			entry.message,
			this.mode.hideThinkingBlock,
			this.mode.getMarkdownThemeWithSettings(),
			this.mode.hiddenThinkingLabel,
			this.mode.outputPad,
			this.getMarkdownTransformers(),
			entry.id,
			entry.timestamp,
		);
	}

	renderBashExecutionLines(entry, width) {
		const message = entry.message;
		const component = new this.components.bashExecutionComponent(
			message.command,
			this.silentUi,
			message.excludeFromContext,
			this.mode.outputPad,
		);
		try {
			if (message.output) {
				component.appendOutput(message.output);
			}
			component.setExpanded(true);
			component.setComplete(
				message.exitCode,
				message.cancelled,
				message.truncated ? { truncated: true } : undefined,
				message.fullOutputPath,
				message.fullOutputError,
			);
			return renderComponentLines(component, width);
		} finally {
			component.loader?.stop?.();
		}
	}

	renderBashPreviewLines(entry, width) {
		const message = entry.message;
		const output = normalizeDetail(message.output);
		const text = output || normalizeDetail(message.command) || "(no output)";
		const theme = getTheme();
		return compactDetailLines(wrapTextWithAnsi(theme.fg("muted", text), width));
	}

	renderExpandableEntryLines(Component, entry, width) {
		const component = new Component(
			entry,
			this.mode.getMarkdownThemeWithSettings(),
			this.mode.outputPad,
			this.getMarkdownTransformers(),
			entry.id,
			entry.timestamp,
		);
		component.setExpanded(true);
		return renderComponentLines(component, width);
	}

	renderCustomMessageLines(entry, width) {
		const renderer = this.mode.session.extensionRunner?.getMessageRenderer?.(entry.customType);
		const component = new this.components.customMessageComponent(
			entry,
			renderer,
			this.mode.getMarkdownThemeWithSettings(),
			this.mode.outputPad,
			this.getMarkdownTransformers(),
			entry.id,
			entry.timestamp,
		);
		component.setExpanded(true);
		return renderComponentLines(component, width);
	}

	renderToolLines(entry, width, result) {
		const component = this.createToolExecutionComponent(entry);
		component.setExpanded(true);
		if (result) {
			component.updateResult(result);
		}
		return renderComponentLines(component, width);
	}

	renderToolResultPreviewLines(entry, width) {
		const component = this.createToolExecutionComponent(entry);
		component.setExpanded(true);
		const callLines = compactDetailLines(renderComponentLines(component, width));
		component.updateResult(entry.message);
		const fullLines = compactDetailLines(renderComponentLines(component, width));
		const resultLines = removeSharedPrefix(callLines, fullLines);
		return resultLines.length > 0 ? resultLines : fullLines;
	}

	renderPreview(entry, info, width) {
		return this.getCachedLines(`preview:${width}:${entry.id}`, () => {
			if (isToolResultEntry(entry)) {
				return this.renderToolResultPreviewLines(entry, width);
			}

			if (entry.type === "message") {
				switch (entry.message.role) {
					case "user": {
						const lines = renderCompactComponentLines(this.createUserMessageComponent(entry), width);
						return lines.length > 0 ? lines : renderCompactPlainTextLines(info.full, width);
					}
					case "assistant": {
						const lines = renderCompactComponentLines(this.createAssistantMessageComponent(entry), width);
						return lines.length > 0 ? lines : renderCompactPlainTextLines(info.full, width);
					}
					case "bashExecution":
						return this.renderBashPreviewLines(entry, width);
				}
			}

			return renderCompactPlainTextLines(info.full, width);
		});
	}

	renderExpanded(entry, info, width) {
		return this.getCachedLines(`expanded:${width}:${entry.id}`, () => {
			if (isToolResultEntry(entry)) {
				return this.renderToolLines(entry, width, entry.message);
			}

			if (entry.type === "message") {
				switch (entry.message.role) {
					case "user": {
						const lines = renderComponentLines(this.createUserMessageComponent(entry), width);
						return compactDetailLines(lines).length > 0 ? lines : renderPlainTextLines(info.full, width);
					}
					case "assistant": {
						const lines = renderComponentLines(this.createAssistantMessageComponent(entry), width);
						return compactDetailLines(lines).length > 0 ? lines : renderPlainTextLines(info.full, width);
					}
					case "bashExecution":
						return this.renderBashExecutionLines(entry, width);
				}
			}

			if (entry.type === "compaction") {
				return this.renderExpandableEntryLines(this.components.compactionSummaryMessageComponent, entry, width);
			}

			if (entry.type === "branch_summary") {
				return this.renderExpandableEntryLines(this.components.branchSummaryMessageComponent, entry, width);
			}

			if (entry.type === "custom_message") {
				return this.renderCustomMessageLines(entry, width);
			}

			return renderPlainTextLines(info.full, width);
		});
	}
}

class TreeXWrapper {
	constructor(selector, mode, nativeComponents) {
		this.selector = selector;
		this.treeList = selector.getTreeList();
		this.mode = mode;
		this.tui = mode.ui;
		this.detailContent = new DetailContentRenderer(mode, this.treeList, nativeComponents);
		this.expandedDetail = new ExpandedDetailPane();
		this.contextUsageCache = new Map();
		patchTreeListRender(this.treeList, this.tui.terminal);
	}

	renderSelector(width) {
		if (isCompactTerminal(this.tui.terminal.rows)) return this.renderCompactSelector(width);
		return {
			lines: removeNativeTreeTrailingSpacer(this.selector.render(width)),
			treeLineCount: this.selector.labelInput ? 0 : getRenderedTreeLineCount(this.treeList),
		};
	}

	renderCompactSelector(width) {
		const theme = getTheme();
		const query = this.treeList.getSearchQuery();
		const filter =
			this.treeList.filterMode === "default"
				? "[default]"
				: (FILTER_LABELS[this.treeList.filterMode] ?? `[${this.treeList.filterMode}]`);
		const cycleKey = getKeybindings().getKeys("app.tree.filter.cycleForward")[0];
		// An unbound action has no shortcut to advertise.
		const cycleHint = cycleKey ? ` ${formatCompactKey(cycleKey)}` : "";
		const border = fitLine(theme.fg("border", "─".repeat(width)), width);
		const lines = [fitLine(`${theme.bold(`  ${filter}${cycleHint}`)} · ${theme.fg("muted", "Type to search")}`, width)];
		if (query) lines.push(fitLine(`  ${theme.fg("muted", "Search:")} ${theme.fg("accent", query)}`, width));
		lines.push(border);

		// Reuse native tree rows and label editing, without rendering Pi's header/help.
		let treeLineCount = 0;
		if (this.selector.labelInput) {
			const labelLines = this.selector.labelInput.render(width);
			lines.push(...labelLines);
			const chromeWithoutBody = lines.length - labelLines.length + 1;
			const detailRows = this.expandedDetail.expanded
				? this.expandedDetail.bodyHeight + EXPANDED_DETAIL_CHROME_LINES
				: DETAIL_BODY_LINES;
			const remainingRows = Math.max(0, this.tui.terminal.rows - chromeWithoutBody - detailRows - labelLines.length);
			for (let index = 0; index < remainingRows; index++) {
				lines.push("");
			}
		} else {
			const treeLines = this.treeList.render(width);
			// Pad short histories so the preview stays at the bottom of the screen.
			while (treeLines.length < this.treeList.maxVisibleLines) treeLines.push("");
			lines.push(...treeLines);
			treeLineCount = treeLines.length;
		}
		lines.push(border);
		return { lines, treeLineCount };
	}

	renderSelectorWithLayout(width) {
		// Pi's tree help wraps based on terminal width. Measure its rendered chrome,
		// then give the remaining rows to the tree and detail pane.
		let rendered = this.renderSelector(width);
		const selectorChromeLines = rendered.lines.length - rendered.treeLineCount;
		const { treeRows, detailBodyRows } = calculateTreeDetailLayout(
			this.tui.terminal.rows,
			this.expandedDetail.expanded,
			selectorChromeLines,
			this.treeList.filteredNodes.length,
		);

		this.expandedDetail.bodyHeight = detailBodyRows;
		if (!this.selector.labelInput && this.treeList.maxVisibleLines !== treeRows) {
			this.treeList.maxVisibleLines = treeRows;
			rendered = this.renderSelector(width);
		}

		return rendered;
	}

	get focused() {
		return this.selector.focused;
	}

	set focused(value) {
		this.selector.focused = value;
	}

	get capturesViewportInput() {
		return this.expandedDetail.expanded || Boolean(this.selector.capturesViewportInput);
	}

	invalidate() {
		this.detailContent.invalidate();
		this.contextUsageCache.clear();
		this.selector.invalidate();
	}

	handleInput(keyData) {
		if (!this.selector.labelInput && matchesKey(keyData, REVIEW_DETAIL_KEY)) {
			this.expandedDetail.toggle();
		} else if (this.expandedDetail.expanded) {
			this.expandedDetail.handleInput(keyData);
		} else {
			this.selector.handleInput(keyData);
		}

		this.tui.requestRender();
	}

	renderStickyLeftLine(theme, width, stickyLeftDepth) {
		const badge = theme.bg(
			"selectedBg",
			` ${theme.bold(theme.fg("accent", "⇤"))} ${theme.bold(theme.fg("accent", `depth ${stickyLeftDepth}`))} `,
		);

		return fitLine(`  ${badge}`, width);
	}

	getSelectedNode() {
		return this.treeList.filteredNodes[this.treeList.selectedIndex] ?? null;
	}

	getContextUsageForEntry(entry) {
		if (this.contextUsageCache.has(entry.id)) {
			return this.contextUsageCache.get(entry.id);
		}
		const usage = getDetailContextUsage(this.mode.session, entry);
		this.contextUsageCache.set(entry.id, usage);
		return usage;
	}

	getDetailMetadata(theme, selected, info) {
		const entry = selected.node.entry;
		const contextUsage = this.getContextUsageForEntry(entry);
		const treeParts = [
			theme.fg("muted", `${this.treeList.selectedIndex + 1}/${this.treeList.filteredNodes.length}`),
			...getTreeFilterParts(this.treeList, theme),
			theme.bold(theme.fg("accent", `DEPTH ${getDisplayDepth(this.treeList, selected)}`)),
			getCurrentPositionPart(this.treeList, selected, theme),
		];

		const entryParts = [theme.bold(info.kind), theme.fg("muted", formatRelativeTime(entry.timestamp))];
		if (info.toolName) entryParts.push(theme.fg("muted", String(info.toolName).toUpperCase()));
		if (selected.node.label) entryParts.push(theme.fg("warning", `[${selected.node.label}]`));

		const metadataGroups = [joinMetadataParts(theme, treeParts), joinMetadataParts(theme, entryParts)];
		const contextPart = formatDetailContextUsage(theme, contextUsage);
		if (contextPart) {
			metadataGroups.push(joinMetadataParts(theme, [theme.fg("muted", "CTX"), contextPart]));
		}

		return metadataGroups.join(theme.fg("muted", METADATA_GROUP_SEPARATOR));
	}

	renderDetailPane(theme, width) {
		const compact = isCompactTerminal(this.tui.terminal.rows);
		const selected = this.getSelectedNode();
		let bodyLines = Array(DETAIL_BODY_LINES).fill("");
		let metadata = theme.fg("muted", "NO SELECTION");
		if (selected) {
			const info = describeEntry(this.treeList, selected.node);
			bodyLines = getDetailBodyLines(this.detailContent.renderPreview(selected.node.entry, info, width), width, theme);
			if (!compact) metadata = this.getDetailMetadata(theme, selected, info);
		}
		const lines = bodyLines.map((line) => fitLine(line, width));
		if (compact) return lines;
		return [fitLine(metadata, width), ...lines, fitLine(theme.fg("border", "─".repeat(width)), width)];
	}

	renderExpandedDetailPane(theme, width) {
		const selected = this.getSelectedNode();
		if (!selected) {
			return this.expandedDetail.renderEmpty(theme, width);
		}

		const entry = selected.node.entry;
		const info = describeEntry(this.treeList, selected.node);

		return this.expandedDetail.render(
			theme,
			width,
			formatFullDetailTitle(info),
			this.detailContent.renderExpanded(entry, info, width),
		);
	}

	render(width) {
		const theme = getTheme();
		const renderWidth = Math.max(1, width);

		const { lines, treeLineCount } = this.renderSelectorWithLayout(renderWidth);
		if (!isCompactTerminal(this.tui.terminal.rows) && treeLineCount > 0) {
			const { stickyLeftDepth } = getStickyLeftState(this.treeList, renderWidth);
			if (stickyLeftDepth) {
				// Native desktop chrome has a spacer before the tree and a border after it.
				const firstTreeLineIndex = lines.length - treeLineCount - 1;
				if (firstTreeLineIndex > 0) {
					lines[firstTreeLineIndex - 1] = this.renderStickyLeftLine(theme, renderWidth, stickyLeftDepth);
				}
			}
		}

		const detailLines = this.expandedDetail.expanded
			? this.renderExpandedDetailPane(theme, renderWidth)
			: this.renderDetailPane(theme, renderWidth);

		return [...lines, ...detailLines];
	}
}

function uninstallTreeXNativePatches(InteractiveMode) {
	const proto = InteractiveMode?.prototype;
	if (!proto) return;
	const patch = proto[SHOW_SELECTOR_PATCH];
	if (!patch) return;

	if (proto.showSelector === patch.patched) {
		proto.showSelector = patch.original;
	}
	delete proto[SHOW_SELECTOR_PATCH];
}

export function installTreeXNativePatches(InteractiveMode, nativeComponents) {
	const proto = InteractiveMode?.prototype;
	if (typeof proto?.showSelector !== "function") {
		return () => {};
	}
	uninstallTreeXNativePatches(InteractiveMode);

	const originalShowSelector = proto.showSelector;
	const patchedShowSelector = function treexShowSelector(create) {
		return originalShowSelector.call(this, (done) => {
			const result = create(done);
			const selector = getTreeSelector(result);
			if (!selector) {
				return result;
			}

			const wrapper = new TreeXWrapper(selector, this, nativeComponents);
			// Keep keyboard focus on the editor-mounted wrapper. A separate render-only
			// overlay covers short screens without making Pi redirect tree input when
			// that overlay becomes invisible on taller terminals.
			const overlayView = {
				render: (width) => wrapper.render(width),
				invalidate: () => wrapper.invalidate(),
			};
			const overlay = this.ui.showOverlay(overlayView, {
				width: "100%",
				maxHeight: "100%",
				anchor: "top-left",
				margin: 0,
				nonCapturing: true,
				visible: (_width, height) => isCompactTerminal(height),
			});
			return {
				component: wrapper,
				focus: wrapper,
				dispose: () => {
					overlay.hide();
					result.dispose?.();
				},
			};
		});
	};

	proto.showSelector = patchedShowSelector;
	proto[SHOW_SELECTOR_PATCH] = {
		original: originalShowSelector,
		patched: patchedShowSelector,
	};
	return () => uninstallTreeXNativePatches(InteractiveMode);
}
