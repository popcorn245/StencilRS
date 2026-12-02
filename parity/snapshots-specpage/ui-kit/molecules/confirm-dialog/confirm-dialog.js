import { registerInstance as __stencil_registerInstance, createEvent as __stencil_createEvent } from "@stencil/core/testing";
import { Host, h } from "@stencil/core/testing";
export const ConfirmDialog = class {
    constructor(hostRef) {
        if (new.target === ConfirmDialog)
            __stencil_registerInstance(this, hostRef);
        this.popConfirm = __stencil_createEvent(this, "popConfirm", 7);
        this.popCancel = __stencil_createEvent(this, "popCancel", 7);
    }
    confirmTitle = 'Confirm';
    message = 'Are you sure?';
    confirmLabel = 'Delete';
    cancelLabel = 'Cancel';
    danger = true;
    isOpen = false;
    popConfirm;
    popCancel;
    resolvePromise = null;
    async confirm() {
        this.isOpen = true;
        return new Promise((resolve) => {
            this.resolvePromise = resolve;
        });
    }
    handleConfirm() {
        this.isOpen = false;
        this.popConfirm.emit();
        this.resolvePromise?.(true);
        this.resolvePromise = null;
    }
    handleKeydown(ev) {
        if (ev.key === 'Escape' && this.isOpen) {
            this.handleCancel();
        }
    }
    handleCancel() {
        this.isOpen = false;
        this.popCancel.emit();
        this.resolvePromise?.(false);
        this.resolvePromise = null;
    }
    render() {
        return (h(Host, { key: '0' },
            h("div", { key: '1', class: { 'cd-backdrop': true, 'cd-backdrop--open': this.isOpen }, onClick: () => this.handleCancel() }),
            h("div", { key: '2', class: { 'cd-panel-wrap': true, 'cd-panel-wrap--open': this.isOpen } },
                h("div", { key: '3', class: { 'cd-panel': true, 'cd-panel--open': this.isOpen } },
                    h("h3", { key: '4', class: "cd-title" }, this.confirmTitle),
                    h("p", { key: '5', class: "cd-message" }, this.message),
                    h("div", { key: '6', class: "cd-actions" },
                        h("button", { key: '7', class: "outline", onClick: () => this.handleCancel() }, this.cancelLabel),
                        h("button", { key: '8', class: { 'cd-btn-danger': this.danger }, onClick: () => this.handleConfirm() }, this.confirmLabel))))));
    }
    static get COMPILER_META() { return {
        "attachInternalsMemberName": null,
        "attachInternalsCustomStates": [],
        "formAssociated": false,
        "tagName": "pop-confirm-dialog",
        "componentClassName": "ConfirmDialog",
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
                "name": "confirmTitle",
                "type": "string",
                "attribute": "confirm-title",
                "reflect": false,
                "mutable": false,
                "required": false,
                "optional": false,
                "defaultValue": "'Confirm'",
                "complexType": {
                    "original": "string",
                    "resolved": "string",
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
                "name": "message",
                "type": "string",
                "attribute": "message",
                "reflect": false,
                "mutable": false,
                "required": false,
                "optional": false,
                "defaultValue": "'Are you sure?'",
                "complexType": {
                    "original": "string",
                    "resolved": "string",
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
                "name": "confirmLabel",
                "type": "string",
                "attribute": "confirm-label",
                "reflect": false,
                "mutable": false,
                "required": false,
                "optional": false,
                "defaultValue": "'Delete'",
                "complexType": {
                    "original": "string",
                    "resolved": "string",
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
                "name": "cancelLabel",
                "type": "string",
                "attribute": "cancel-label",
                "reflect": false,
                "mutable": false,
                "required": false,
                "optional": false,
                "defaultValue": "'Cancel'",
                "complexType": {
                    "original": "string",
                    "resolved": "string",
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
                "name": "danger",
                "type": "boolean",
                "attribute": "danger",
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
                    "text": ""
                },
                "internal": false,
                "getter": false,
                "setter": false
            }],
        "virtualProperties": [],
        "states": [{
                "name": "isOpen"
            }],
        "methods": [{
                "name": "confirm",
                "docs": {
                    "text": "",
                    "tags": []
                },
                "complexType": {
                    "signature": "() => Promise<boolean>",
                    "parameters": [],
                    "references": {
                        "Promise": {
                            "location": "global",
                            "id": "global::Promise"
                        }
                    },
                    "return": "Promise<boolean>"
                },
                "internal": false
            }],
        "listeners": [{
                "name": "keydown",
                "method": "handleKeydown",
                "capture": false,
                "passive": false,
                "target": "window"
            }],
        "events": [{
                "name": "popConfirm",
                "method": "popConfirm",
                "bubbles": true,
                "cancelable": true,
                "composed": true,
                "docs": {
                    "tags": [],
                    "text": ""
                },
                "complexType": {
                    "original": "void",
                    "resolved": "void",
                    "references": {}
                },
                "internal": false
            }, {
                "name": "popCancel",
                "method": "popCancel",
                "bubbles": true,
                "cancelable": true,
                "composed": true,
                "docs": {
                    "tags": [],
                    "text": ""
                },
                "complexType": {
                    "original": "void",
                    "resolved": "void",
                    "references": {}
                },
                "internal": false
            }],
        "watchers": [],
        "doesExtend": false,
        "styles": [{
                "modeName": "$",
                "styleId": "POP-CONFIRM-DIALOG",
                "styleStr": null,
                "styleIdentifier": null,
                "externalStyles": [{
                        "absolutePath": "./ui-kit/molecules/confirm-dialog/confirm-dialog.css",
                        "relativePath": "confirm-dialog.css",
                        "originalComponentPath": "confirm-dialog.css"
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
        "hasListener": true,
        "hasListenerTarget": true,
        "hasListenerTargetWindow": true,
        "hasListenerTargetDocument": false,
        "hasListenerTargetBody": false,
        "hasMember": true,
        "hasMethod": true,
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
        "hasState": true,
        "hasStyle": true,
        "hasVdomAttribute": true,
        "hasVdomXlink": false,
        "hasVdomClass": true,
        "hasVdomFunctional": false,
        "hasVdomKey": true,
        "hasVdomListener": true,
        "hasVdomPropOrAttr": false,
        "hasVdomPropOrAttrPrefix": false,
        "hasVdomRef": false,
        "hasVdomRender": true,
        "hasVdomStyle": false,
        "hasVdomText": true,
        "hasSignalsImport": false,
        "hasWatchCallback": false,
        "isPlain": false,
        "isCssOnly": false,
        "htmlAttrNames": ["key", "class", "onClick"],
        "htmlTagNames": ["div", "h3", "p", "button"],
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
//# sourceMappingURL=confirm-dialog.js.map