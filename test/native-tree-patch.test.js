import assert from "node:assert/strict";
import test from "node:test";
import {
	AssistantMessageComponent,
	BashExecutionComponent,
	BranchSummaryMessageComponent,
	CompactionSummaryMessageComponent,
	CustomMessageComponent,
	InteractiveMode,
	ToolExecutionComponent,
	TreeSelectorComponent,
	UserMessageComponent,
	estimateTokens,
} from "@earendil-works/pi-coding-agent";
import { TuiMainScreen, getKeybindings, setKeybindings, visibleWidth } from "@earendil-works/pi-tui";
import { KeybindingsManager } from "../node_modules/@earendil-works/pi-coding-agent/dist/core/keybindings.js";

import { installTreeXNativePatches } from "../src/treex-component.ts";
import treexExtension from "../treex.ts";

const THEME_KEY = Symbol.for("@earendil-works/pi-coding-agent:theme");
setKeybindings(new KeybindingsManager());

function createTheme() {
	return {
		fg: (_name, text) => text,
		bg: (_name, text) => text,
		bold: (text) => text,
		italic: (text) => text,
	};
}

function createStyledTheme() {
	return {
		fg: (_name, text) => `\u001b[31m${text}\u001b[39m`,
		bg: (_name, text) => `\u001b[44m${text}\u001b[49m`,
		bold: (text) => `\u001b[1m${text}\u001b[22m`,
		italic: (text) => `\u001b[3m${text}\u001b[23m`,
	};
}

function createInteractiveModeClass() {
	return class InteractiveMode {
		constructor(rows = 24) {
			this.ui = {
				terminal: { rows },
				setFocus: (focus) => {
					this.focus = focus;
				},
				requestRender: () => {},
				showOverlay: (component, options) => {
					this.overlay = { component, options, hidden: false };
					return {
						hide: () => {
							this.overlay.hidden = true;
						},
					};
				},
			};
			this.editor = { name: "editor" };
			this.editorContainer = {
				clear: () => {
					this.cleared = true;
				},
				addChild: (child) => {
					this.child = child;
				},
			};
			this.sessionManager = {
				getLeafId: () => "branch-5",
				getCwd: () => process.cwd(),
			};
		}

		getRegisteredToolDefinition() {
			return undefined;
		}

		getMarkdownThemeWithSettings() {
			return {};
		}

		getUserMessageText(message) {
			if (message.role !== "user") return "";
			if (typeof message.content === "string") return message.content;
			return message.content
				.filter((block) => block.type === "text")
				.map((block) => block.text)
				.join("");
		}

		showSelector(create) {
			const done = () => {
				created.dispose?.();
				this.editorContainer.clear();
				this.editorContainer.addChild(this.editor);
				this.ui.setFocus(this.editor);
			};

			this.done = done;
			const created = create(done);
			const { component, focus } = created;
			this.editorContainer.clear();
			this.editorContainer.addChild(component);
			this.ui.setFocus(focus);
			this.ui.requestRender();
		}
	};
}

function makeNode(id, parentId, text, children = []) {
	return {
		entry: {
			id,
			parentId,
			timestamp: "2024-01-01T00:00:00.000Z",
			type: "message",
			message: {
				role: "user",
				content: text,
			},
		},
		children,
	};
}

function makeMessageNode(id, parentId, message, children = []) {
	return {
		entry: {
			id,
			parentId,
			timestamp: "2024-01-01T00:00:00.000Z",
			type: "message",
			message,
		},
		children,
	};
}

function collectEntries(tree) {
	const entries = [];
	const stack = [...tree].reverse();

	while (stack.length > 0) {
		const node = stack.pop();
		entries.push(node.entry);
		for (let index = node.children.length - 1; index >= 0; index--) {
			stack.push(node.children[index]);
		}
	}

	return entries;
}

function getBranchEntries(tree, entryId) {
	const entries = collectEntries(tree);
	const byId = new Map(entries.map((entry) => [entry.id, entry]));
	const branch = [];
	let currentId = entryId;

	while (currentId) {
		const entry = byId.get(currentId);
		if (!entry) break;
		branch.push(entry);
		currentId = entry.parentId;
	}

	return branch.reverse();
}

function createTree() {
	const branch8 = makeNode("branch-8", "branch-7", "branch message 8");
	const branch7 = makeNode("branch-7", "branch-6", "branch message 7", [branch8]);
	const branch6 = makeNode("branch-6", "branch-5", "branch message 6", [branch7]);
	const branch5 = makeNode("branch-5", "branch-4", "selected branch message", [branch6]);
	const branch4 = makeNode("branch-4", "branch-3", "branch message 4", [branch5]);
	const branch3 = makeNode("branch-3", "branch-2", "branch message 3", [branch4]);
	const branch2 = makeNode("branch-2", "branch-1", "branch message 2", [branch3]);
	const branch1 = makeNode("branch-1", "branch", "branch message 1", [branch2]);
	const branch = makeNode("branch", "root", "branch start", [branch1]);
	const sibling = makeNode("sibling", "root", "sibling branch");
	const root = makeNode("root", null, "root", [branch, sibling]);
	return [root];
}

function createDeepTree() {
	let node = makeNode("deep-39", "deep-38", "deep message 39");
	for (let index = 38; index >= 0; index--) {
		node = makeNode(`deep-${index}`, index === 0 ? null : `deep-${index - 1}`, `deep message ${index}`, [node]);
	}
	node.children.push(makeNode("deep-sibling", "deep-0", "sibling branch"));
	return [node];
}

function createToolResultTree() {
	const toolResult = makeMessageNode("tool-result", "assistant-tool-call", {
		role: "toolResult",
		toolCallId: "call-bash-1",
		toolName: "bash",
		content: [{ type: "text", text: "line 1\nline 2" }],
		isError: false,
	});
	const assistantToolCall = makeMessageNode(
		"assistant-tool-call",
		"user-root",
		{
			role: "assistant",
			content: [
				{
					type: "toolCall",
					id: "call-bash-1",
					name: "bash",
					arguments: { command: "echo hello" },
				},
			],
			stopReason: "toolUse",
		},
		[toolResult],
	);
	const userRoot = makeNode("user-root", null, "run the command", [assistantToolCall]);
	return [userRoot];
}

function createBashExecutionTree() {
	const bash = makeMessageNode("bash-detail", "user-root", {
		role: "bashExecution",
		command: "npm test",
		output: "line 1\nline 2",
		exitCode: 0,
		cancelled: false,
	});
	const userRoot = makeNode("user-root", null, "run tests", [bash]);
	return [userRoot];
}

function createAssistantDetailTree() {
	const assistant = makeMessageNode("assistant-detail", "user-root", {
		role: "assistant",
		content: [{ type: "text", text: "Hello\n\nI am the assistant\nAnd I'm here to help you" }],
		api: "openai-responses",
		provider: "openai",
		model: "gpt-test",
		usage: {
			input: 12000,
			output: 345,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 12345,
			cost: {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				total: 0,
			},
		},
		stopReason: "stop",
		timestamp: 1704067200000,
	});
	const userRoot = makeNode("user-root", null, "say hello", [assistant]);
	return [userRoot];
}

function createNativeComponents({
	assistantMessageComponent = AssistantMessageComponent,
	bashExecutionComponent = BashExecutionComponent,
	branchSummaryMessageComponent = BranchSummaryMessageComponent,
	compactionSummaryMessageComponent = CompactionSummaryMessageComponent,
	customMessageComponent = CustomMessageComponent,
	toolExecutionComponent = ToolExecutionComponent,
	userMessageComponent = UserMessageComponent,
} = {}) {
	return {
		assistantMessageComponent,
		bashExecutionComponent,
		branchSummaryMessageComponent,
		compactionSummaryMessageComponent,
		customMessageComponent,
		toolExecutionComponent,
		userMessageComponent,
	};
}

function renderWrappedTree({
	tree = createTree(),
	leafId = "branch-5",
	initialSelectedId,
	filterMode,
	nativeComponents = createNativeComponents(),
	theme = createTheme(),
	modelRuntime = { getModel: () => undefined },
	outputPad = 1,
	rows = 40,
	ui,
} = {}) {
	globalThis[THEME_KEY] = theme;

	const InteractiveMode = createInteractiveModeClass();
	installTreeXNativePatches(InteractiveMode, nativeComponents);

	const mode = new InteractiveMode(rows);
	if (ui) mode.ui = ui;
	mode.ui.setFocus(mode.editor);
	mode.outputPad = outputPad;
	const entries = collectEntries(tree);
	mode.sessionManager.getEntries = () => entries;
	mode.sessionManager.getBranch = (entryId = leafId) => getBranchEntries(tree, entryId);
	mode.session = {
		sessionManager: mode.sessionManager,
		modelRuntime,
	};

	const selector = new TreeSelectorComponent(
		tree,
		leafId,
		rows,
		() => {},
		() => mode.done(),
		() => {},
		initialSelectedId,
		filterMode,
	);

	mode.showSelector(() => ({ component: selector, focus: selector }));
	return { mode, selector, lines: mode.child.render(80) };
}

function simulateWrappedTreeHelp(selector) {
	const helpLines = ["extra help one", "extra help two", "extra help three", "extra help four"];
	const renderNativeSelector = selector.render.bind(selector);
	selector.render = (width) => {
		const lines = renderNativeSelector(width);
		lines.splice(4, 0, ...helpLines);
		return lines;
	};
	return helpLines;
}

function findLine(lines, text) {
	return lines.find((line) => line.includes(text));
}

test("native tree patch can be removed and reinstalled", () => {
	const InteractiveMode = createInteractiveModeClass();
	const originalShowSelector = InteractiveMode.prototype.showSelector;
	const nativeComponents = createNativeComponents();

	const firstUnpatch = installTreeXNativePatches(InteractiveMode, nativeComponents);
	assert.notEqual(InteractiveMode.prototype.showSelector, originalShowSelector);

	firstUnpatch();
	assert.equal(InteractiveMode.prototype.showSelector, originalShowSelector);

	const secondUnpatch = installTreeXNativePatches(InteractiveMode, nativeComponents);
	assert.notEqual(InteractiveMode.prototype.showSelector, originalShowSelector);

	secondUnpatch();
	assert.equal(InteractiveMode.prototype.showSelector, originalShowSelector);
});

test("native tree patch wraps the real tree selector and renders without crashing", () => {
	const { mode, selector, lines } = renderWrappedTree();
	const wrapper = mode.child;
	const detailHeader = findLine(lines, "DEPTH");

	assert.notEqual(wrapper, selector);
	assert.equal(mode.focus, wrapper);
	assert.ok(lines.some((line) => line.includes("selected branch message")));
	assert.ok(lines.some((line) => line.includes("CURRENT")));
	assert.match(detailHeader ?? "", /\d+\/\d+ · DEPTH \d+ · CURRENT\s+│\s+USER/);
	assert.ok(findLine(lines, "selected branch message")?.startsWith("◆ "));
});

for (const initialRows of [20, 40]) {
	test(`real TUI keeps tree input focused across resizes starting at ${initialRows} rows`, () => {
		const ui = new TuiMainScreen({ rows: initialRows, columns: 80, hideCursor: () => {} });
		// Exercise native input routing without starting terminal IO or render timers.
		ui.requestRender = () => {};
		ui.requestImmediateRender = () => {};
		const { mode, selector } = renderWrappedTree({ rows: initialRows, ui });
		const wrapper = mode.child;

		for (const rows of [initialRows, 20, 40, 39, 50]) {
			ui.terminal.rows = rows;
			wrapper.render(80);
			ui.handleTerminalInput("x");
			assert.equal(ui.getFocusedComponent(), wrapper);
			assert.equal(selector.getTreeList().getSearchQuery(), "x");
			ui.handleTerminalInput("\x1b");
			assert.equal(selector.getTreeList().getSearchQuery(), "");
			ui.handleTerminalInput("\x12");
			assert.equal(wrapper.expandedDetail.expanded, true);
			ui.handleTerminalInput("\x1b");
			assert.equal(wrapper.expandedDetail.expanded, false);
		}

		ui.handleTerminalInput("\x1b");
		assert.equal(mode.child, mode.editor);
		assert.equal(ui.getFocusedComponent(), mode.editor);
		assert.equal(ui.hasOverlay(), false);
	});
}

test("short terminals hide help and fill the available height across resizes", () => {
	const { mode, selector } = renderWrappedTree({ rows: 20, filterMode: "no-tools" });
	const children = [...selector.children];
	const help = children.find((child) => child.constructor.name === "TreeHelp");
	const helpLines = help.render(40);
	const compactLines = mode.child.render(40);

	assert.equal(compactLines.length, 20);
	assert.ok(compactLines[0].includes("[no-tools] ^o · Type to search"));
	assert.equal(selector.getTreeList().maxVisibleLines, 14);
	assert.ok(compactLines[compactLines.length - 4].includes("─"));
	assert.ok(!compactLines.at(-1).includes("─"));
	const searchIndex = compactLines.findIndex((line) => line.includes("Type to search"));
	assert.ok(compactLines[searchIndex + 1].includes("─"));
	assert.ok(compactLines[searchIndex + 2].trim().length > 0);
	assert.notEqual(mode.overlay.component, mode.child);
	assert.deepEqual(mode.overlay.component.render(40), compactLines);
	assert.equal(mode.overlay.options.width, "100%");
	assert.equal(mode.overlay.options.maxHeight, "100%");
	assert.equal(mode.overlay.options.anchor, "top-left");
	assert.equal(mode.overlay.options.margin, 0);
	assert.equal(mode.overlay.options.nonCapturing, true);
	assert.equal(mode.overlay.options.visible(40, 20), true);
	assert.equal(mode.overlay.options.visible(40, 35), true);
	assert.equal(mode.overlay.options.visible(40, 40), false);
	assert.ok(compactLines.some((line) => line.includes("[no-tools] ^o · Type to search")));
	assert.ok(!compactLines.some((line) => line.includes("Session Tree")));
	assert.ok(compactLines.some((line) => line.includes("selected branch message")));
	assert.ok(!compactLines.some((line) => line.includes("DEPTH")));
	for (const line of helpLines) assert.ok(!compactLines.includes(line));
	assert.deepEqual(selector.children, children);

	mode.ui.terminal.rows = 35;
	const keyboardHiddenLines = mode.child.render(40);
	assert.equal(keyboardHiddenLines.length, 35);
	for (const line of helpLines) assert.ok(!keyboardHiddenLines.includes(line));

	mode.ui.terminal.rows = 40;
	const tallLines = mode.child.render(40);
	for (const line of helpLines) assert.ok(tallLines.includes(line));
	assert.ok(tallLines.some((line) => line.includes("DEPTH")));

	mode.ui.terminal.rows = 39;
	assert.equal(mode.child.render(40).length, 39);
	mode.child.handleInput("\x12");
	const expandedLines = mode.child.render(40);
	assert.equal(expandedLines.length, 39);
	for (const line of helpLines) assert.ok(!expandedLines.includes(line));
	mode.child.handleInput("\x1b");
	mode.child.handleInput("\x1b");
	assert.equal(mode.overlay.hidden, true);
	assert.equal(mode.child, mode.editor);
});

test("compact search adds a query row only while searching", () => {
	const { mode, selector } = renderWrappedTree({ rows: 20 });
	const initialLines = mode.child.render(40);
	const initialTreeRows = selector.getTreeList().maxVisibleLines;
	assert.equal(initialLines.length, 20);
	assert.ok(!initialLines.some((line) => line.includes("Search:")));

	for (const character of "selected") mode.child.handleInput(character);
	const searchLines = mode.child.render(40);
	assert.equal(searchLines.length, 20);
	assert.ok(findLine(searchLines, "Search: selected"));
	assert.ok(findLine(searchLines, "[default] ^o · Type to search"));
	assert.equal(selector.getTreeList().maxVisibleLines, initialTreeRows - 1);

	mode.child.handleInput("\x1b");
	const clearedLines = mode.child.render(40);
	assert.equal(clearedLines.length, 20);
	assert.ok(!clearedLines.some((line) => line.includes("Search:")));
	assert.equal(selector.getTreeList().maxVisibleLines, initialTreeRows);
});

test("compact filter hint follows configured cycling keys", () => {
	const previous = getKeybindings();
	try {
		setKeybindings(new KeybindingsManager({ "app.tree.filter.cycleForward": "alt+shift+o" }));
		const { mode } = renderWrappedTree({ rows: 35 });
		assert.ok(findLine(mode.child.render(60), "[default] ⌥⇧o · Type to search"));
	} finally {
		setKeybindings(previous);
	}
});

test("compact layout reuses native label editing", () => {
	const { mode, selector } = renderWrappedTree({ rows: 20 });
	selector.showLabelInput("branch-5", "existing label");
	const nativeLabelLines = selector.labelInput.render(40);
	const labelLines = mode.child.render(40);
	assert.equal(labelLines.length, 20);
	for (const line of nativeLabelLines) assert.ok(labelLines.includes(line));
	selector.hideLabelInput();
	assert.equal(mode.child.render(40).length, 20);
});

test("compact layout omits the cycling hint when the action is unbound", () => {
	const previous = getKeybindings();
	try {
		setKeybindings(new KeybindingsManager({ "app.tree.filter.cycleForward": [] }));
		const { mode } = renderWrappedTree({ rows: 20 });
		assert.ok(findLine(mode.child.render(40), "[default] · Type to search"));
	} finally {
		setKeybindings(previous);
	}
});

test("sticky-left removes the final indentation level on narrow terminals", () => {
	const { mode, lines: wideLines } = renderWrappedTree({ rows: 14 });
	const narrowLines = mode.child.render(40);
	const narrowCurrentLine = findLine(narrowLines, "selected branch message");
	const wideCurrentLine = findLine(wideLines, "selected branch message");

	assert.ok(narrowCurrentLine);
	assert.ok(wideCurrentLine);
	assert.equal(narrowCurrentLine.indexOf("u:"), 2);
	assert.equal(wideCurrentLine.indexOf("u:"), 5);
});

test("compact tree omits path dots while preserving current and selection gutters", () => {
	const assistant = makeMessageNode("assistant", "user", {
		role: "assistant",
		content: [{ type: "text", text: "reply with • in the content" }],
	});
	const user = makeNode("user", null, "question", [assistant]);
	const { mode, selector } = renderWrappedTree({ tree: [user], leafId: "assistant", rows: 20 });
	const treeList = selector.getTreeList();
	const activePathIds = treeList.activePathIds;
	const compactLines = mode.child.render(40);
	assert.equal(findLine(compactLines, "u: question"), "  u: question");
	assert.ok(findLine(compactLines, "a: reply")?.startsWith("◆ a:"));
	assert.ok(findLine(compactLines, "reply with • in the content"));
	assert.equal(treeList.activePathIds, activePathIds);
	assert.ok(activePathIds.has("assistant"));

	treeList.selectedIndex = treeList.filteredNodes.findIndex((node) => node.node.entry.id === "user");
	assert.ok(findLine(mode.child.render(40), "u: question")?.startsWith("› u:"));
	mode.ui.terminal.rows = 40;
	const tallLines = mode.child.render(40);
	assert.ok(findLine(tallLines, "user: question")?.includes("• user:"));
	assert.ok(findLine(tallLines, "assistant: reply")?.includes("• assistant:"));
});

test("compact tree abbreviates role labels without changing message content", () => {
	const assistant = makeMessageNode("assistant", "user", {
		role: "assistant",
		content: [{ type: "text", text: "assistant: reply" }],
	});
	const user = makeNode("user", null, "user: question", [assistant]);
	const { mode, selector } = renderWrappedTree({ tree: [user], leafId: "assistant", rows: 35 });
	const compactLines = mode.child.render(60);
	assert.ok(findLine(compactLines, "u: user: question"));
	assert.ok(findLine(compactLines, "a: assistant: reply"));

	const treeList = selector.getTreeList();
	assert.equal(treeList.getEntryDisplayText(user, false), "u: user: question");
	assert.equal(treeList.getEntryDisplayText(assistant, false), "a: assistant: reply");

	mode.ui.terminal.rows = 40;
	const tallLines = mode.child.render(60);
	assert.ok(findLine(tallLines, "user: user: question"));
	assert.ok(findLine(tallLines, "assistant: assistant: reply"));
});

test("selector chrome is measured before placing the sticky-left status", () => {
	const { mode, selector } = renderWrappedTree({ tree: createDeepTree(), leafId: "deep-20" });
	const wrappedHelpLines = simulateWrappedTreeHelp(selector);
	const lines = mode.child.render(80);
	const stickyStatusIndex = lines.findIndex((line) => line.includes("⇤"));

	for (const helpLine of wrappedHelpLines) {
		assert.ok(lines.includes(helpLine));
	}
	assert.ok(stickyStatusIndex >= 0);
	assert.ok(lines[stickyStatusIndex + 1].includes("deep message"));
	assert.ok(lines.some((line) => line.includes("Type to search:")));
});

test("expanded detail layout accounts for wrapped selector chrome", () => {
	const { mode, selector } = renderWrappedTree({ tree: createDeepTree(), leafId: "deep-20" });
	simulateWrappedTreeHelp(selector);
	mode.child.handleInput("\x12");
	const lines = mode.child.render(80);

	assert.equal(lines.length, mode.ui.terminal.rows);
	assert.ok(lines.some((line) => line.includes("FULL USER MESSAGE")));
});

test("tree status is folded into the detail header", () => {
	const { lines } = renderWrappedTree({ filterMode: "no-tools" });
	const detailHeader = findLine(lines, "DEPTH");

	const detailHeaderIndex = lines.findIndex((line) => line.includes("DEPTH"));

	assert.match(detailHeader ?? "", /\d+\/\d+ · \[no-tools\] · DEPTH \d+/);
	assert.ok(!lines.some((line) => line.trim().startsWith("(") && line.includes("[no-tools]")));
	assert.ok(lines[detailHeaderIndex - 1]?.includes("─"));
});

test("current row gets an accent marker when it is visible but not selected", () => {
	const { lines } = renderWrappedTree({ initialSelectedId: "branch-6" });
	const currentLine = findLine(lines, "selected branch message");
	const detailHeader = findLine(lines, "DEPTH");

	assert.ok(currentLine?.startsWith("◆ "));
	assert.ok(currentLine?.includes("│     • user: selected branch message"));
	assert.ok(lines.some((line) => line.includes("↑ CURRENT")));
	assert.match(detailHeader ?? "", /DEPTH \d+ · ↑ CURRENT\s+│/);
});

test("detail pane shows when current is below the selected row", () => {
	const { lines } = renderWrappedTree({ initialSelectedId: "branch-4" });
	const detailHeader = findLine(lines, "DEPTH");

	assert.ok(lines.some((line) => line.includes("↓ CURRENT")));
	assert.match(detailHeader ?? "", /DEPTH \d+ · ↓ CURRENT\s+│/);
});

test("current row marker stays visible when its surrounding branch is folded", () => {
	const { mode } = renderWrappedTree();
	const treeList = mode.child.treeList;

	treeList.foldedNodes.add("branch-4");
	treeList.applyFilter();

	const lines = mode.child.render(80);
	const currentLine = findLine(lines, "branch message 4");

	assert.ok(!lines.some((line) => line.includes("selected branch message")));
	assert.ok(currentLine?.startsWith("◆ "));
	assert.ok(currentLine?.includes("branch message 4"));
});

test("current row marker is hidden when search filters out the current row", () => {
	const { mode } = renderWrappedTree({ initialSelectedId: "branch-4" });
	const treeList = mode.child.treeList;

	treeList.searchQuery = "branch message 4";
	treeList.applyFilter();

	const lines = mode.child.render(80);
	const detailHeader = findLine(lines, "DEPTH");

	assert.ok(!lines.some((line) => line.startsWith("◆ ")));
	assert.match(detailHeader ?? "", /DEPTH \d+ · ↓ CURRENT\s+│/);
});

test("tool result detail pane prioritizes result lines over the tool command", () => {
	const { lines } = renderWrappedTree({
		tree: createToolResultTree(),
		leafId: "tool-result",
		initialSelectedId: "tool-result",
		filterMode: "all",
		theme: createStyledTheme(),
	});

	assert.ok(!lines.some((line) => line.includes("$ echo hello")));
	assert.ok(lines.some((line) => line.includes("line 1")));
	assert.ok(lines.some((line) => line.includes("line 2")));
});

test("bash preview shows output without command/status chrome", () => {
	const { lines, mode } = renderWrappedTree({
		tree: createBashExecutionTree(),
		leafId: "bash-detail",
		initialSelectedId: "bash-detail",
		filterMode: "all",
	});

	assert.ok(lines.some((line) => line.includes("line 1")));
	assert.ok(lines.some((line) => line.includes("line 2")));
	assert.ok(!lines.some((line) => line.includes("$ npm test")));

	mode.child.handleInput("\x12");
	const expandedLines = mode.child.render(80);
	assert.ok(expandedLines.some((line) => line.includes("$ npm test")));
});

test("assistant detail uses ModelRuntime context and removes blank lines", () => {
	const { lines } = renderWrappedTree({
		tree: createAssistantDetailTree(),
		leafId: "assistant-detail",
		initialSelectedId: "assistant-detail",
		filterMode: "all",
		modelRuntime: {
			getModel(provider, modelId) {
				if (provider === "openai" && modelId === "gpt-test") {
					return { contextWindow: 100000 };
				}
				return undefined;
			},
		},
	});

	assert.ok(lines.some((line) => line.includes("12.3%/100k")));
	assert.ok(lines.some((line) => line.includes("Hello")));
	assert.ok(lines.some((line) => line.includes("I am the assistant")));
	assert.ok(lines.some((line) => line.includes("And I'm here to help you")));
});

function appendEntry(parent, entry) {
	const node = {
		entry: { parentId: parent.entry.id, timestamp: parent.entry.timestamp, ...entry },
		children: [],
	};
	parent.children.push(node);
	return node;
}

function renderContextTree(tree, selectedId) {
	return renderWrappedTree({
		tree,
		leafId: selectedId,
		filterMode: "all",
		modelRuntime: { getModel: () => ({ contextWindow: 100000 }) },
	});
}

for (const replacement of [null, { content: "short replacement" }]) {
	test(`context ${replacement === null ? "omission" : "replacement"} invalidates earlier usage at the selected row`, () => {
		const tree = createAssistantDetailTree();
		tree[0].entry.message.content = "x".repeat(40000);
		const assistant = tree[0].children[0];
		const edit = appendEntry(assistant, {
			id: "context-edit",
			type: "context_edit",
			targetId: "user-root",
			replacement,
		});
		const expectedTokens =
			estimateTokens(assistant.entry.message) +
			(replacement ? estimateTokens({ role: "user", content: replacement.content }) : 0);
		const { lines, mode } = renderContextTree(tree, edit.entry.id);
		assert.ok(findLine(lines, `${(expectedTokens / 1000).toFixed(1)}%/100k`));
		assert.ok(findLine(lines, "CONTEXT EDIT"));
		assert.ok(findLine(lines, `${replacement ? "Replace in" : "Omit from"} model context: user-root`));
		if (replacement) assert.ok(findLine(lines, replacement.content));

		mode.child.handleInput("\x12");
		const expanded = mode.child.render(80);
		assert.ok(findLine(expanded, "FULL CONTEXT EDIT"));
		if (replacement) assert.ok(findLine(expanded, replacement.content));

		// Later edits must not affect the estimate at an earlier selection.
		assert.ok(findLine(renderContextTree(tree, assistant.entry.id).lines, "12.3%/100k"));

		const response = appendEntry(edit, {
			id: "fresh-assistant",
			type: "message",
			message: {
				...assistant.entry.message,
				usage: { ...assistant.entry.message.usage, input: 2000, output: 0, totalTokens: 2000 },
			},
		});
		assert.ok(findLine(renderContextTree(tree, response.entry.id).lines, "2.0%/100k"));
	});
}

test("context is estimated when the only assistant is omitted", () => {
	const tree = createAssistantDetailTree();
	tree[0].entry.message.content = "x".repeat(8000);
	const edit = appendEntry(tree[0].children[0], {
		id: "omit-only-assistant",
		type: "context_edit",
		targetId: "assistant-detail",
		replacement: null,
	});
	assert.ok(findLine(renderContextTree(tree, edit.entry.id).lines, "2.0%/100k"));
});

test("context estimates resolve system deltas after edits", () => {
	const tree = createAssistantDetailTree();
	const assistant = tree[0].children[0];
	const system = appendEntry(assistant, {
		id: "system-initial",
		type: "message",
		message: { role: "system", content: "", sections: { guidance: "x".repeat(40000) }, timestamp: 0 },
	});
	const delta = appendEntry(system, {
		id: "system-delta",
		type: "message",
		message: { role: "system", content: "", sections: { guidance: "short guidance" }, timestamp: 0 },
	});
	const edit = appendEntry(delta, {
		id: "edit-with-system",
		type: "context_edit",
		targetId: "user-root",
		replacement: null,
	});
	const tokens = estimateTokens(assistant.entry.message) + estimateTokens(delta.entry.message);
	assert.ok(findLine(renderContextTree(tree, edit.entry.id).lines, `${(tokens / 1000).toFixed(1)}%/100k`));
});

test("zero-usage responses after edits do not hide the projected estimate", () => {
	const tree = createAssistantDetailTree();
	const assistant = tree[0].children[0];
	const edit = appendEntry(assistant, {
		id: "large-edit",
		type: "context_edit",
		targetId: "user-root",
		replacement: { content: "x".repeat(8000) },
	});
	const response = appendEntry(edit, {
		id: "zero-usage",
		type: "message",
		message: {
			...assistant.entry.message,
			usage: { ...assistant.entry.message.usage, input: 0, output: 0, totalTokens: 0 },
		},
	});
	const tokens = 2000 + 2 * estimateTokens(assistant.entry.message);
	assert.ok(findLine(renderContextTree(tree, response.entry.id).lines, `${(tokens / 1000).toFixed(1)}%/100k`));
});

test("edits on sibling branches do not affect the selected branch", () => {
	const tree = createAssistantDetailTree();
	const assistant = tree[0].children[0];
	appendEntry(assistant, {
		id: "sibling-edit",
		type: "context_edit",
		targetId: "user-root",
		replacement: null,
	});
	const sibling = appendEntry(assistant, {
		id: "sibling-user",
		type: "message",
		message: { role: "user", content: "x".repeat(4000) },
	});
	assert.ok(findLine(renderContextTree(tree, sibling.entry.id).lines, "13.3%/100k"));
});

test("context replacement drawer shows full structured content", () => {
	const tree = createAssistantDetailTree();
	const edit = appendEntry(tree[0].children[0], {
		id: "structured-edit",
		type: "context_edit",
		targetId: "user-root",
		replacement: { content: [{ type: "text", text: "one\ntwo\nthree\nfour\nfive" }] },
	});
	const { mode, lines } = renderContextTree(tree, edit.entry.id);
	assert.ok(findLine(lines, "^r full"));
	mode.child.handleInput("\x12");
	const expanded = mode.child.render(80);
	assert.ok(findLine(expanded, "FULL CONTEXT EDIT"));
	mode.child.handleInput("\x1b[F");
	assert.ok(findLine(mode.child.render(80), "five"));
});

test("post-compaction usage must survive projection", () => {
	const tree = createAssistantDetailTree();
	const assistant = tree[0].children[0];
	const compaction = appendEntry(assistant, {
		id: "compaction",
		type: "compaction",
		summary: "Summary",
		firstKeptEntryId: assistant.entry.id,
		tokensBefore: 12345,
	});
	assert.ok(findLine(renderContextTree(tree, compaction.entry.id).lines, "?/100k"));
	const response = appendEntry(compaction, {
		id: "post-compaction",
		type: "message",
		message: assistant.entry.message,
	});
	assert.ok(findLine(renderContextTree(tree, response.entry.id).lines, "12.3%/100k"));
	const edit = appendEntry(response, {
		id: "omit-response",
		type: "context_edit",
		targetId: response.entry.id,
		replacement: null,
	});
	assert.ok(findLine(renderContextTree(tree, edit.entry.id).lines, "?/100k"));
});

test("custom entry string data renders as human text", () => {
	const tree = [
		{
			entry: {
				id: "custom-human",
				parentId: null,
				timestamp: "2024-01-01T00:00:00.000Z",
				type: "custom",
				customType: "note",
				data: "first line\nsecond line",
			},
			children: [],
		},
	];

	const { lines } = renderWrappedTree({
		tree,
		leafId: "custom-human",
		initialSelectedId: "custom-human",
		filterMode: "all",
	});

	const rendered = lines.join("\n");
	assert.match(rendered, /first line/);
	assert.match(rendered, /second line/);
	assert.doesNotMatch(rendered, /\\n/);
});

test("detail pane shows an inline review hint when content is truncated", () => {
	const truncatedTree = [
		makeMessageNode("long-assistant", null, {
			role: "assistant",
			content: [{ type: "text", text: "one\ntwo\nthree\nfour" }],
			stopReason: "stop",
		}),
	];
	const shortTree = [
		makeMessageNode("short-assistant", null, {
			role: "assistant",
			content: [{ type: "text", text: "one\ntwo\nthree" }],
			stopReason: "stop",
		}),
	];

	const { lines: truncatedLines } = renderWrappedTree({
		tree: truncatedTree,
		leafId: "long-assistant",
		initialSelectedId: "long-assistant",
		filterMode: "all",
	});
	const { lines: shortLines } = renderWrappedTree({
		tree: shortTree,
		leafId: "short-assistant",
		initialSelectedId: "short-assistant",
		filterMode: "all",
	});

	assert.ok(truncatedLines.some((line) => line.includes("^r full")));
	assert.ok(!shortLines.some((line) => line.includes("^r full")));
});

test("ctrl+r toggles a full detail drawer", () => {
	const tree = [
		makeMessageNode("long-assistant", null, {
			role: "assistant",
			content: [{ type: "text", text: "one\ntwo\nthree\nfour" }],
			stopReason: "stop",
		}),
	];
	const { mode } = renderWrappedTree({
		tree,
		leafId: "long-assistant",
		initialSelectedId: "long-assistant",
		filterMode: "all",
	});

	mode.child.handleInput("\x12");

	assert.equal(mode.focus, mode.child);
	assert.equal(mode.child.expandedDetail.expanded, true);
	const expandedLines = mode.child.render(60);
	assert.ok(expandedLines.some((line) => line.includes("FULL ASSISTANT MESSAGE")));
	assert.ok(expandedLines.some((line) => line.includes("one")));
	assert.ok(expandedLines.some((line) => line.includes("two")));
	assert.ok(expandedLines.some((line) => line.includes("three")));
	assert.ok(expandedLines.some((line) => line.includes("four")));
	assert.ok(expandedLines.some((line) => line.includes("Esc/^r collapse")));

	mode.child.handleInput("\x1b");
	assert.equal(mode.child.expandedDetail.expanded, false);
});

test("detail pane pluralizes relative time metadata", () => {
	const cases = [
		{ ageMs: 3 * 60 * 1000, expected: "3 MINS AGO", unexpected: "3 MIN AGO" },
		{ ageMs: 3 * 60 * 60 * 1000, expected: "3 HRS AGO", unexpected: "3 HR AGO" },
		{ ageMs: 3 * 24 * 60 * 60 * 1000, expected: "3 DAYS AGO", unexpected: "3 DAY AGO" },
		{ ageMs: 3 * 30 * 24 * 60 * 60 * 1000, expected: "3 MOS AGO", unexpected: "3 MO AGO" },
		{ ageMs: 2 * 12 * 30 * 24 * 60 * 60 * 1000, expected: "2 YRS AGO", unexpected: "2 YR AGO" },
	];

	for (const { ageMs, expected, unexpected } of cases) {
		const tree = [makeNode("recent-root", null, "recent message")];
		tree[0].entry.timestamp = new Date(Date.now() - ageMs).toISOString();

		const { lines } = renderWrappedTree({
			tree,
			leafId: "recent-root",
			initialSelectedId: "recent-root",
			filterMode: "all",
		});

		assert.ok(lines.some((line) => line.includes(expected)));
		assert.ok(!lines.some((line) => line.includes(unexpected)));
	}
});

test("detail message components receive pi's configured output padding", () => {
	const constructorOutputPads = [];
	class TrackingUserMessageComponent {
		constructor(_text, _theme, outputPad) {
			constructorOutputPads.push(["user", outputPad]);
		}

		render() {
			return ["tracked user message"];
		}
	}

	class TrackingAssistantMessageComponent {
		constructor(_message, _hideThinking, _theme, _hiddenThinkingLabel, outputPad) {
			constructorOutputPads.push(["assistant", outputPad]);
		}

		render() {
			return ["tracked assistant message"];
		}
	}

	renderWrappedTree({
		nativeComponents: createNativeComponents({ userMessageComponent: TrackingUserMessageComponent }),
		outputPad: 3,
	});
	renderWrappedTree({
		tree: createAssistantDetailTree(),
		leafId: "assistant-detail",
		initialSelectedId: "assistant-detail",
		nativeComponents: createNativeComponents({
			assistantMessageComponent: TrackingAssistantMessageComponent,
		}),
		outputPad: 3,
	});

	assert.deepEqual(constructorOutputPads, [
		["user", 3],
		["assistant", 3],
	]);
});

test("detail pane can render user messages with native styling", () => {
	const { lines } = renderWrappedTree({
		tree: createAssistantDetailTree(),
		leafId: "assistant-detail",
		initialSelectedId: "user-root",
		theme: createStyledTheme(),
	});

	assert.ok(lines.some((line) => line.includes("\u001b[44m")));
	assert.ok(lines.some((line) => line.includes("say hello")));
});

test("treex patches the public runtime with a Bun virtual executable path", (t) => {
	const originalArgv1 = process.argv[1];
	const before = InteractiveMode.prototype.showSelector;
	t.after(() => {
		process.argv[1] = originalArgv1;
	});
	process.argv[1] = "/$bunfs/root/pi";

	let shutdown;
	const pi = {
		on(event, handler) {
			assert.equal(event, "session_shutdown");
			shutdown = handler;
			t.after(handler);
		},
	};

	treexExtension(pi);
	assert.notEqual(InteractiveMode.prototype.showSelector, before);

	shutdown();
	assert.equal(InteractiveMode.prototype.showSelector, before);

	treexExtension(pi);
	assert.notEqual(InteractiveMode.prototype.showSelector, before);
});

test("render never exceeds requested width even below 20 columns", () => {
	for (const rows of [20, 40]) {
		for (const width of [1, 10, 19]) {
			const { mode } = renderWrappedTree({ rows });
			const lines = mode.child.render(width);
			for (const line of lines) {
				assert.ok(visibleWidth(line) <= width, `width=${width} rows=${rows}: got ${visibleWidth(line)} for ${line}`);
			}

			mode.child.handleInput("\x12");
			const expandedLines = mode.child.render(width);
			for (const line of expandedLines) {
				assert.ok(
					visibleWidth(line) <= width,
					`expanded width=${width} rows=${rows}: got ${visibleWidth(line)} for ${line}`,
				);
			}
		}
	}
});

test("rendering bash and tool details does not trigger requestRender loops", () => {
	let requestRenderCalls = 0;
	const { mode: bashMode } = renderWrappedTree({
		tree: createBashExecutionTree(),
		leafId: "bash-detail",
		initialSelectedId: "bash-detail",
		filterMode: "all",
	});
	bashMode.ui.requestRender = () => {
		requestRenderCalls++;
	};
	bashMode.child.expandedDetail.expanded = true;
	bashMode.child.render(80);
	assert.equal(requestRenderCalls, 0);

	const { mode: toolMode } = renderWrappedTree({
		tree: createToolResultTree(),
		leafId: "tool-result",
		initialSelectedId: "tool-result",
		filterMode: "all",
	});
	toolMode.getRegisteredToolDefinition = () => ({
		renderCall: (_args, _theme, ctx) => {
			ctx.invalidate();
			return { render: () => ["custom call"] };
		},
		renderResult: () => ({ render: () => ["custom result"] }),
	});
	toolMode.ui.requestRender = () => {
		requestRenderCalls++;
	};
	toolMode.child.render(80);
	assert.equal(requestRenderCalls, 0);
});

test("capturesViewportInput tracks selector and expanded detail state for alt-screen mode", () => {
	const { mode, selector } = renderWrappedTree({ rows: 40 });
	const wrapper = mode.child;

	assert.equal(wrapper.capturesViewportInput, true);

	selector.showLabelInput("branch-5", "lbl");
	assert.equal(wrapper.capturesViewportInput, false);

	selector.hideLabelInput();
	assert.equal(wrapper.capturesViewportInput, true);

	wrapper.handleInput("\x12");
	assert.equal(wrapper.capturesViewportInput, true);
});

test("folding an unrelated branch does not misplace the current marker when current is filtered out", () => {
	const siblingChild = makeNode("sibling-child", "sibling", "sibling child message");
	const sibling = makeNode("sibling", "root", "sibling branch", [siblingChild]);
	const assistant = makeMessageNode("assistant-leaf", "root", {
		role: "assistant",
		content: [{ type: "text", text: "assistant leaf" }],
	});
	const root = makeNode("root", null, "root", [assistant, sibling]);

	const { mode } = renderWrappedTree({
		tree: [root],
		leafId: "assistant-leaf",
		filterMode: "user-only",
	});
	const treeList = mode.child.treeList;
	treeList.foldedNodes.add("sibling");
	treeList.applyFilter();

	const lines = mode.child.render(80);
	assert.ok(!lines.some((line) => line.startsWith("◆ ")));
});

test("narrow sticky-left retains one indent level when a visible row needs a branch connector or fold marker", () => {
	const deepLeaf = makeNode("deep-leaf", "sub-a", "sub a leaf");
	const subA = makeNode("sub-a", "branch-2", "sub branch a", [deepLeaf]);
	const subB = makeNode("sub-b", "branch-2", "sub branch b");
	const branch2 = makeNode("branch-2", "branch-1", "branch 2", [subA, subB]);
	const branch1 = makeNode("branch-1", "branch-0", "branch 1", [branch2]);
	const branch0 = makeNode("branch-0", "root", "branch 0", [branch1]);
	const sibling = makeNode("sibling", "root", "root sibling");
	const root = makeNode("root", null, "root", [branch0, sibling]);

	const { mode } = renderWrappedTree({
		tree: [root],
		leafId: "sub-a",
		initialSelectedId: "sub-a",
		rows: 10,
	});
	const treeList = mode.child.treeList;
	treeList.foldedNodes.add("sub-a");
	treeList.applyFilter();

	const narrowLines = mode.child.render(40);
	const subALine = findLine(narrowLines, "sub branch a");
	assert.ok(subALine);
	assert.ok(subALine.includes("├⊞"), `expected connector + fold marker in: ${subALine}`);
});

test("missing currentLeafId omits current direction indicator", () => {
	const { lines } = renderWrappedTree({
		leafId: "non-existent-id",
		initialSelectedId: "branch-5",
	});
	const detailHeader = findLine(lines, "DEPTH");
	assert.ok(detailHeader);
	assert.ok(!detailHeader.includes("CURRENT"));
});

test("tool-call-only assistant and image-only user messages fall back to extracted detail content", () => {
	const toolCallOnlyAssistant = makeMessageNode("assistant-tc", "user-img", {
		role: "assistant",
		content: [{ type: "toolCall", id: "call-1", name: "read", arguments: { path: "README.md" } }],
		stopReason: "toolUse",
	});
	const imageOnlyUser = makeMessageNode(
		"user-img",
		null,
		{
			role: "user",
			content: [{ type: "image", data: "AAAA", mimeType: "image/png" }],
		},
		[toolCallOnlyAssistant],
	);

	const { mode: userMode, lines: userLines } = renderWrappedTree({
		tree: [imageOnlyUser],
		leafId: "assistant-tc",
		initialSelectedId: "user-img",
		filterMode: "all",
	});
	assert.ok(userLines.some((line) => line.includes("[image]")));
	userMode.child.handleInput("\x12");
	assert.ok(userMode.child.render(80).some((line) => line.includes("[image]")));

	const { mode: assistantMode, lines: assistantLines } = renderWrappedTree({
		tree: [imageOnlyUser],
		leafId: "assistant-tc",
		initialSelectedId: "assistant-tc",
		filterMode: "all",
	});
	assert.ok(assistantLines.some((line) => line.includes("read")));
	assert.ok(assistantLines.some((line) => line.includes("README.md")));
	assistantMode.child.handleInput("\x12");
	const expanded = assistantMode.child.render(80);
	assert.ok(expanded.some((line) => line.includes("README.md")));
});

test("system message entries show sections and content in detail view", () => {
	const systemNode = makeMessageNode("sys-1", null, {
		role: "system",
		content: "Base prompt",
		sections: { rules: "Be concise" },
	});
	const { lines } = renderWrappedTree({
		tree: [systemNode],
		leafId: "sys-1",
		initialSelectedId: "sys-1",
		filterMode: "all",
	});
	assert.ok(findLine(lines, "SYSTEM"));
	assert.ok(findLine(lines, "Base prompt"));
	assert.ok(findLine(lines, "[rules]"));
});

test("detail pane strips OSC 133 prompt zone markers from user and assistant messages", () => {
	const { lines: userLines } = renderWrappedTree({
		tree: createAssistantDetailTree(),
		leafId: "assistant-detail",
		initialSelectedId: "user-root",
	});
	const { lines: assistantLines } = renderWrappedTree({
		tree: createAssistantDetailTree(),
		leafId: "assistant-detail",
		initialSelectedId: "assistant-detail",
	});
	for (const line of [...userLines, ...assistantLines]) {
		assert.ok(!line.includes("\x1b]133;"), `unexpected OSC 133 sequence in: ${JSON.stringify(line)}`);
	}
});

test("expanded detail handles End followed by Up before render and respects keybindings", () => {
	const longText = Array.from({ length: 40 }, (_, i) => `line-${i + 1}`).join("\n");
	const tree = [
		makeMessageNode("long-msg", null, {
			role: "assistant",
			content: [{ type: "text", text: longText }],
			stopReason: "stop",
		}),
	];
	const { mode } = renderWrappedTree({
		tree,
		leafId: "long-msg",
		initialSelectedId: "long-msg",
		rows: 20,
	});
	mode.child.handleInput("\x12");
	mode.child.render(60);

	// End then Up without an intervening render should move up by 1 line from bottom.
	mode.child.handleInput("\x1b[F");
	mode.child.handleInput("\x1b[A");
	const afterEndUp = mode.child.render(60);
	assert.ok(findLine(afterEndUp, "line-39"));
	assert.ok(!findLine(afterEndUp, "line-40"));

	// Expanded detail on a 1-node tree should reclaim unused tree rows for body lines.
	assert.ok(mode.child.expandedDetail.bodyHeight > 10);

	// Configured cancel key collapses expanded detail.
	const previous = getKeybindings();
	try {
		setKeybindings(new KeybindingsManager({ "tui.select.cancel": "ctrl+q" }));
		mode.child.handleInput("\x11");
		assert.equal(mode.child.expandedDetail.expanded, false);
	} finally {
		setKeybindings(previous);
	}
});

test("detail content and context usage caches avoid redundant work and reset on invalidate", () => {
	let userConstructs = 0;
	let getEntriesCalls = 0;

	class CountingUserComponent {
		constructor() {
			userConstructs++;
		}
		render() {
			return ["line 1", "line 2", "line 3", "line 4"];
		}
	}

	const { mode } = renderWrappedTree({
		nativeComponents: createNativeComponents({ userMessageComponent: CountingUserComponent }),
		modelRuntime: { getModel: () => ({ contextWindow: 100000 }) },
	});
	const originalGetEntries = mode.sessionManager.getEntries;
	mode.sessionManager.getEntries = () => {
		getEntriesCalls++;
		return originalGetEntries();
	};

	userConstructs = 0;
	getEntriesCalls = 0;
	mode.child.render(80);
	mode.child.render(80);
	assert.equal(userConstructs, 0);
	assert.equal(getEntriesCalls, 0);

	mode.child.invalidate();
	mode.child.render(80);
	assert.equal(userConstructs, 1);
	assert.equal(getEntriesCalls, 1);
});

test("defensive handling for null timestamps, circular custom data, undefined context_edit replacement, and unknown host", () => {
	const circular = { label: "loop" };
	circular.self = circular;
	const customNode = {
		entry: {
			id: "custom-circ",
			parentId: null,
			timestamp: null,
			type: "custom",
			customType: "circ",
			data: circular,
		},
		children: [],
	};
	const editNode = {
		entry: {
			id: "edit-undef",
			parentId: "custom-circ",
			timestamp: null,
			type: "context_edit",
			targetId: "custom-circ",
			replacement: undefined,
		},
		children: [],
	};
	customNode.children.push(editNode);

	const { lines: customLines } = renderWrappedTree({
		tree: [customNode],
		leafId: "custom-circ",
		initialSelectedId: "custom-circ",
		filterMode: "all",
	});
	assert.ok(findLine(customLines, "UNKNOWN TIME"));
	assert.ok(findLine(customLines, "[object Object]"));

	const { lines: editLines } = renderWrappedTree({
		tree: [customNode],
		leafId: "edit-undef",
		initialSelectedId: "edit-undef",
		filterMode: "all",
	});
	assert.ok(findLine(editLines, "Omit from model context: custom-circ"));

	// Unknown filter mode in compact mode falls back cleanly.
	const { mode } = renderWrappedTree({ rows: 20 });
	mode.child.treeList.filterMode = "future-mode";
	const compactLines = mode.child.render(50);
	assert.ok(findLine(compactLines, "[future-mode]"));
	assert.ok(!compactLines.some((line) => line.includes("undefined")));

	// Incompatible host returns a no-op unpatch safely.
	const noopUnpatch = installTreeXNativePatches(class IncompatibleHost {}, createNativeComponents());
	assert.equal(typeof noopUnpatch, "function");
	noopUnpatch();
});
