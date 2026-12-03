import { registerInstance as __stencil_registerInstance, createEvent as __stencil_createEvent } from "@stencil/core/testing";
import { h } from "@stencil/core/testing";
export const PopThreadSelect = class {
    constructor(hostRef) {
        if (new.target === PopThreadSelect)
            __stencil_registerInstance(this, hostRef);
        this.popThreadChange = __stencil_createEvent(this, "popThreadChange", 7);
    }
    /** Threads the user may post into. */
    threads = [];
    /** The currently selected thread id. */
    value = '';
    /** Pin the daily ("Today") threads above the topic threads. */
    showToday = true;
    disabled = false;
    /** Visible label for the control. */
    label = 'Post to';
    /** Emitted with the newly-picked thread id. The HOST persists it. */
    popThreadChange;
    options() {
        const list = Array.isArray(this.threads) ? this.threads.filter((t) => t && t.id) : [];
        if (!this.showToday)
            return list;
        // Stable partition: dailies first, everything else in the given order.
        return [...list.filter((t) => t.kind === 'daily'), ...list.filter((t) => t.kind !== 'daily')];
    }
    onChange = (ev) => {
        const threadId = ev.target.value;
        if (!threadId)
            return;
        this.popThreadChange.emit({ threadId });
    };
    render() {
        const options = this.options();
        const empty = options.length === 0;
        const daily = options.filter((t) => t.kind === 'daily');
        const topics = options.filter((t) => t.kind !== 'daily');
        const grouped = this.showToday && daily.length > 0 && topics.length > 0;
        return (h("label", { key: '0', class: "tsel" },
            h("span", { key: '1', class: "tsel__label" }, this.label),
            h("select", { key: '2', class: "tsel__select", disabled: this.disabled || empty, "aria-label": this.label, onChange: this.onChange }, empty ? (h("option", { value: "" }, "No threads yet")) : grouped ? ([
                h("optgroup", { label: "Today" }, daily.map((t) => (h("option", { key: t.id, value: t.id, selected: t.id === this.value }, t.title)))),
                h("optgroup", { label: "Topics" }, topics.map((t) => (h("option", { key: t.id, value: t.id, selected: t.id === this.value }, t.title)))),
            ]) : (options.map((t) => (h("option", { key: t.id, value: t.id, selected: t.id === this.value }, t.title)))))));
    }
    static get COMPILER_META() { return {
        "attachInternalsMemberName": null,
        "attachInternalsCustomStates": [],
        "formAssociated": false,
        "tagName": "pop-thread-select",
        "componentClassName": "PopThreadSelect",
        "elementRef": null,
        "encapsulation": "scoped",
        "shadowDelegatesFocus": false,
        "shadowClonable": false,
        "shadowSerializable": false,
        "shadowMode": null,
        "slotAssignment": null,
        "shadowReferenceTarget": null,
        "patches": null,
        "properties": [{
                "name": "threads",
                "type": "unknown",
                "attribute": undefined,
                "reflect": false,
                "mutable": false,
                "required": false,
                "optional": false,
                "defaultValue": "[]",
                "complexType": {
                    "original": "ThreadOption[]",
                    "resolved": "ThreadOption[]",
                    "references": {
                        "ThreadOption": {
                            "location": "local",
                            "path": "ui-kit/molecules/thread-select/thread-select.tsx",
                            "id": "ui-kit/molecules/thread-select/thread-select.tsx::ThreadOption"
                        }
                    }
                },
                "docs": {
                    "tags": [],
                    "text": "Threads the user may post into."
                },
                "internal": false,
                "getter": false,
                "setter": false
            }, {
                "name": "value",
                "type": "string",
                "attribute": "value",
                "reflect": false,
                "mutable": false,
                "required": false,
                "optional": false,
                "defaultValue": "''",
                "complexType": {
                    "original": "string",
                    "resolved": "string",
                    "references": {}
                },
                "docs": {
                    "tags": [],
                    "text": "The currently selected thread id."
                },
                "internal": false,
                "getter": false,
                "setter": false
            }, {
                "name": "showToday",
                "type": "boolean",
                "attribute": "show-today",
                "reflect": false,
                "mutable": false,
                "required": false,
                "optional": false,
                "defaultValue": "true",
                "complexType": {
                    "original": "boolean",
                    "resolved": "boolean",
                    "references": {}
                },
                "docs": {
                    "tags": [],
                    "text": "Pin the daily (\"Today\") threads above the topic threads."
                },
                "internal": false,
                "getter": false,
                "setter": false
            }, {
                "name": "disabled",
                "type": "boolean",
                "attribute": "disabled",
                "reflect": false,
                "mutable": false,
                "required": false,
                "optional": false,
                "defaultValue": "false",
                "complexType": {
                    "original": "boolean",
                    "resolved": "boolean",
                    "references": {}
                },
                "docs": {
                    "tags": [],
                    "text": ""
                },
                "internal": false,
                "getter": false,
                "setter": false
            }, {
                "name": "label",
                "type": "string",
                "attribute": "label",
                "reflect": false,
                "mutable": false,
                "required": false,
                "optional": false,
                "defaultValue": "'Post to'",
                "complexType": {
                    "original": "string",
                    "resolved": "string",
                    "references": {}
                },
                "docs": {
                    "tags": [],
                    "text": "Visible label for the control."
                },
                "internal": false,
                "getter": false,
                "setter": false
            }],
        "virtualProperties": [],
        "states": [],
        "methods": [],
        "listeners": [],
        "events": [{
                "name": "popThreadChange",
                "method": "popThreadChange",
                "bubbles": true,
                "cancelable": true,
                "composed": true,
                "docs": {
                    "tags": [],
                    "text": "Emitted with the newly-picked thread id. The HOST persists it."
                },
                "complexType": {
                    "original": "ThreadChangeDetail",
                    "resolved": "ThreadChangeDetail",
                    "references": {
                        "ThreadChangeDetail": {
                            "location": "local",
                            "path": "ui-kit/molecules/thread-select/thread-select.tsx",
                            "id": "ui-kit/molecules/thread-select/thread-select.tsx::ThreadChangeDetail"
                        }
                    }
                },
                "internal": false
            }],
        "watchers": [],
        "doesExtend": false,
        "styles": [{
                "modeName": "$",
                "styleId": "POP-THREAD-SELECT",
                "styleStr": null,
                "styleIdentifier": null,
                "externalStyles": [{
                        "absolutePath": "./ui-kit/molecules/thread-select/thread-select.css",
                        "relativePath": "thread-select.css",
                        "originalComponentPath": "thread-select.css"
                    }]
            }],
        "globalStyles": [],
        "internal": false,
        "sourceMapPath": null,
        "serializers": [],
        "deserializers": [],
        "hasAttributeChangedCallbackFn": false,
        "hasComponentWillLoadFn": false,
        "hasComponentDidLoadFn": false,
        "hasComponentShouldUpdateFn": false,
        "hasComponentWillUpdateFn": false,
        "hasComponentDidUpdateFn": false,
        "hasComponentWillRenderFn": false,
        "hasComponentDidRenderFn": false,
        "hasConnectedCallbackFn": false,
        "hasDeserializer": false,
        "hasDisconnectedCallbackFn": false,
        "hasEvent": true,
        "hasLifecycle": false,
        "hasListener": false,
        "hasListenerTarget": false,
        "hasListenerTargetWindow": false,
        "hasListenerTargetDocument": false,
        "hasListenerTargetBody": false,
        "hasMember": true,
        "hasMethod": false,
        "hasMode": false,
        "hasModernPropertyDecls": true,
        "hasAttribute": true,
        "hasProp": true,
        "hasPropNumber": false,
        "hasPropBoolean": true,
        "hasPropString": true,
        "hasPropMutable": false,
        "hasReflect": false,
        "hasRenderFn": true,
        "hasSerializer": false,
        "hasSlot": false,
        "hasState": false,
        "hasStyle": true,
        "hasVdomAttribute": true,
        "hasVdomXlink": false,
        "hasVdomClass": true,
        "hasVdomFunctional": false,
        "hasVdomKey": true,
        "hasVdomListener": true,
        "hasVdomPropOrAttr": true,
        "hasVdomPropOrAttrPrefix": false,
        "hasVdomRef": false,
        "hasVdomRender": true,
        "hasVdomStyle": false,
        "hasVdomText": true,
        "hasSignalsImport": false,
        "hasWatchCallback": false,
        "isPlain": false,
        "isCssOnly": false,
        "htmlAttrNames": ["key", "class", "disabled", "aria-label", "onChange", "value", "label", "selected"],
        "htmlTagNames": ["label", "span", "select", "option", "optgroup"],
        "htmlParts": [],
        "htmlSlots": [],
        "isUpdateable": true,
        "dependents": [],
        "directDependents": [],
        "directDependencies": [],
        "hasPatchAll": false,
        "hasPatchChildren": false,
        "hasPatchClone": false,
        "hasPatchInsert": false
    }; }
};
//# sourceMappingURL=thread-select.js.map