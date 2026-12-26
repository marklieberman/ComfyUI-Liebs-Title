import { app } from '../../scripts/app.js';
import { api } from '../../scripts/api.js';

const originalQueuePrompt = api.queuePrompt;
const promptToPlaceholderMap = [];
var lastRunningPrompt = null;
// Variables from the most recently completed prompt. They are kept so the
// title retains its last rendered values instead of reverting to (no value).
var lastCompletedVars = null;

/**
 * Generate a unique identifier using current millis and random.
 */
function generateTitleTabId() {
    return `${new Date().valueOf()}_${Math.floor(Math.random() * 1000)}`
}

// Generate or restore the title tab ID.
const TITLE_TAB_ID_KEY  = 'liebsTitleTabId';
var titleTabId = sessionStorage.getItem(TITLE_TAB_ID_KEY);
if (titleTabId) {
    console.log('Restored title tab ID', titleTabId);
} else {
    titleTabId = generateTitleTabId();
    sessionStorage.setItem(TITLE_TAB_ID_KEY, titleTabId);
}

/**
 * Force all LiebsTitleVar nodes in the graph to carry the current session's
 * title tab id. The graph file may contain a stale tab id (e.g. saved by a
 * different session or an earlier run), so the value is refreshed every time
 * the prompt is queued rather than trusted from the serialized graph.
 */
function syncTabIdWidgets() {
    if (!app.graph) return;
    for (const node of app.graph.nodes ?? []) {
        if (node.comfyClass !== 'LiebsTitleVar' && node.type !== 'LiebsTitleVar') continue;
        for (const widget of node.widgets ?? []) {
            if (widget.name === 'title_tab_id') {
                widget.value = titleTabId;
            }
        }
    }
}

/**
 * Intercept prompt submissions and record the placeholder and variable associated with the prompt ID.
 */
api.queuePrompt = async function(graph, ...args) {
    // The graph may still carry a stale tab id from a serialized file — always use the live one.
    syncTabIdWidgets();

    const placeholder = app.graph.extra.liebsTabTitleFormat ?? '%title%';

    return originalQueuePrompt.apply(this, [graph, ...args]).then(data => {
        if (data && data.prompt_id) {
            promptToPlaceholderMap.push({
                promptId: data.prompt_id,
                placeholder,
                variables: {}
            });
        }
        return data;
    });
};

/**
 * Monitor execution lifecycle events to keep track of the currently executing prompt ID.
 */
api.addEventListener("execution_start", (event) => {
    lastRunningPrompt = event.detail.prompt_id;
});
function finalizePrompt(promptId) {
    const index = promptToPlaceholderMap.findIndex(v => v.promptId === promptId);
    if (index >= 0) {
        const [data] = promptToPlaceholderMap.splice(index, 1);
        // Keep the last rendered values — the title should not lose them after completion.
        lastCompletedVars = data.variables;
    }
    if (lastRunningPrompt === promptId) {
        lastRunningPrompt = null;
    }
}
api.addEventListener("execution_error", (event) => {
    finalizePrompt(event.detail.prompt_id);
});
api.addEventListener("execution_interrupted", (event) => {
    finalizePrompt(event.detail.prompt_id);
});
api.addEventListener("execution_success", (event) => {
    finalizePrompt(event.detail.prompt_id);
});

// Monitors the document title for changes.
var observing = false;
const observer = new MutationObserver(function(mutations) {
    mutations.forEach(function(mutation) {        
        onDocumentTitleChanged(mutation.target.textContent);        
    });
});

// Store a copy of the real document title.
var realTitle = document.title;
var lastTitle = null;

// Start or stop watching the document title for changes.
function watchDocumentTitle(enabled) {
    if (enabled && !observing) {
        observing = true;
        const options =  {
            subtree: true,
            characterData: true,
            childList: true
        };
        const titleElement = document.querySelector('head > title');
        if (!titleElement) {
            console.warn('LiebsTitle: <title> element not found; title updates will not be observed.');
            observing = false;
            return;
        }
        observer.observe(titleElement, options);
    } else
    if (!enabled && observing) {
        observing = false;
        observer.disconnect();
    }
}

// Update the document title using our format when someone else modifies it.
function onDocumentTitleChanged(title) {
    if (title !== lastTitle) {
        // Store the real document title.    
        realTitle = title;

        // Replace it with our title.
        doPlaceholderTitleUpdate(title);
    }
}

// Update the title using a placeholder format string.
function doPlaceholderTitleUpdate(title) {
    const promptData = promptToPlaceholderMap.find(data => data.promptId === lastRunningPrompt),
          placeholder = promptData
                ? promptData.placeholder
                : app.graph.extra.liebsTabTitleFormat,
          // While a prompt runs, its own variables take precedence; any variables from the
          // most recently completed prompt are kept so the title retains its last rendered values.
          variables = promptData
                ? { ...lastCompletedVars, ...promptData.variables }
                : lastCompletedVars;

    lastTitle = buildTitle(placeholder ?? '%title%', variables, title);
    document.title = lastTitle;
}

/**
 * Apply the (graph or prompt-specific) format string to the raw title.
 *
 * Variables are substituted in the format *before* the raw title is inserted, so
 * that any %-tokens inside the real title can never be re-interpreted as placeholders,
 * and the built-in %title% token stays protected from unknown-variable cleanup.
 */
function buildTitle(placeholder, variables, title) {
    if (typeof placeholder !== 'string' || placeholder.length === 0) {
        placeholder = '%title%';
    }

    // Case-insensitive lookup so a variable named e.g. "Color" matches a %color% token.
    const lookup = new Map();
    if (variables) {
        for (const key of Object.keys(variables)) {
            lookup.set(String(key).toLowerCase(), variables[key]);
        }
    }

    // Insert known per-run variables first (exact-name match, case-insensitive).
    placeholder = placeholder.replace(/%([a-z0-9_]+)%/ig, (token, name) => {
        const normalized = name.toLowerCase();
        if (normalized === 'title') return token; // built-in token — kept for the final step
        if (lookup.has(normalized)) return String(lookup.get(normalized));
        return token; // unknown token — replaced with (no value) below
    });

    // Any remaining unknown %token% is replaced with (no value).
    placeholder = placeholder.replace(/%([a-z0-9_]+)%/ig, (token, name) => {
        return name.toLowerCase() === 'title' ? token : '(no value)';
    });

    // Insert the raw title LAST — its contents are never re-scanned.
    placeholder = placeholder.replaceAll('%title%', title);

    return placeholder;
}

// Set the new document title format.
function setDocumentTitleFormat(format) {
    // Wrap a the update with change events so that the ChangeTracker will recognize that the graph was modified.
    document.dispatchEvent(new CustomEvent('litegraph:canvas', {
        detail: {
            subType: 'before-change'
        }
    }));
    
    app.graph.extra.liebsTabTitleFormat = format;

    document.dispatchEvent(new CustomEvent('litegraph:canvas', {
        detail: {
            subType: 'after-change'
        }
    }));

    onDocumentTitleChanged(realTitle);
}

// Register the ComfyUI extension.
app.registerExtension({
	name: 'LiebsTitle',
    setup() {
        // Add a change title menu item to the context menu.
        const r = LGraphCanvas.prototype.getCanvasMenuOptions ;
        LGraphCanvas.prototype.getCanvasMenuOptions  = function (name, value, options) {
            const menu = r.apply(this, arguments);
            menu.push({ 
                content: 'Set Browser Tab Title', 
                callback: () => {
                    // Prompt for a tab title.
                    const format = prompt('Provide new title format:', app.graph.extra.liebsTabTitleFormat);
                    if (format) {
                        setDocumentTitleFormat(format);
                    }
                } 
            });
            return menu;
        };

        // Listen for new variable values from the nodes.
        api.addEventListener('liebs-title-vars', (event) => { 
            const detail = event.detail;

            if (titleTabId !== detail.title_tab_id) {
                // Not the tab that ran the prompt.
                return;
            }

            // Assign the variables to the prompt-specific data.
            const data = promptToPlaceholderMap.find(v => v.promptId === event.detail.prompt_id);
            if (data) {
                Object.assign(data.variables, detail.variables);
            }
            
            setTimeout(() => onDocumentTitleChanged(realTitle));
        });
    },
    async beforeRegisterNodeDef(nodeType, nodeData, app) {
        if (nodeType.comfyClass === 'LiebsTitleVar') { 
            const onNodeCreated = nodeType.prototype.onNodeCreated;
            nodeType.prototype.onNodeCreated = function () {     
                const r = onNodeCreated?.apply(this, arguments);

                // Add a custom widget for the hidden title_tab_id input.
                // Nothing is displayed in the node.
                this.addCustomWidget({
                    type: 'STRING',
                    name: 'title_tab_id',
                    computeSize() {
                        return [0,0]
                    },
                    async serializeValue(nodeId, widgetIndex) {
                        return titleTabId;
                    }
                });

                return r;
            }
        }
    },
    afterConfigureGraph() {
        // The graph may be freshly loaded — refresh hidden tab id widgets so stale values
        // from the serialized graph can never be sent to the server.
        syncTabIdWidgets();

        // Start with a clean slate for the newly loaded graph: no variables from
        // a previous graph should linger in the title.
        lastCompletedVars = null;

        // Start watching the title before re-applying our format.
        watchDocumentTitle(true);

        // Set the document title on first load of the graph.
        onDocumentTitleChanged(realTitle);
    }
});

/**
 * We generate a unique ID for each tab running ComfyUI. This unique "title tab ID" makes the messages from the prompt 
 * server addressable to the tabs. The title tab ID is stored in sessionStorage so it will persist even when the tab 
 * is refreshed. 
 * 
 * The Duplicate Tab function in browsers will also duplicate the sessionStorage contents. Using a BroadcastChannel, we 
 * can ask other ComfyUI tabs if the title tab ID we restored is already being used. A new title tab ID can be 
 * generated if so.
 */

// Setup a channel to communicate with other tabs running ComfyUI.
const broadcastChannel = new BroadcastChannel('liebs-title');
broadcastChannel.addEventListener('message', (event) => {    
    const message = event.data;    
    switch (message?.topic) {
        // Another tab is asking for our title tab ID.
        case 'getTitleTabId':            
            broadcastChannel.postMessage({
                topic: 'usingTitleTabId',
                titleTabId
            });
            break;
        // Another tab is reporting which title tab ID it is using.
        case 'usingTitleTabId':            
            if (message.titleTabId === titleTabId) {
                // Need to generate a new title tab ID.
                titleTabId = generateTitleTabId();
                sessionStorage.setItem(TITLE_TAB_ID_KEY, titleTabId);
                console.log('Generated a new title tab ID', titleTabId);
            }
    }
});

// Ask all of the other tabs for their title tab ID.
broadcastChannel.postMessage({
    topic: 'getTitleTabId'
});
