import { registerInstance as __stencil_registerInstance } from "@stencil/core/testing";
import { h } from "@stencil/core/testing";
export const ListenCmp = class {
    constructor(hostRef) {
        if (new.target === ListenCmp)
            __stencil_registerInstance(this, hostRef);
    }
    onClick() { }
    onScroll() { }
    onKey() { }
    onTouch() { }
    onResize() { }
    onMany() { }
    render() {
        return h("div", { key: '0' });
    }
    static get COMPILER_META() { return {
        "attachInternalsMemberName": null,
        "attachInternalsCustomStates": [],
        "formAssociated": false,
        "tagName": "listen-cmp",
        "componentClassName": "ListenCmp",
        "elementRef": null,
        "encapsulation": "none",
        "shadowDelegatesFocus": false,
        "shadowClonable": false,
        "shadowSerializable": false,
        "shadowMode": null,
        "slotAssignment": null,
        "shadowReferenceTarget": null,
        "patches": null,
        "properties": [],
        "virtualProperties": [],
        "states": [],
        "methods": [],
        "listeners": [{
                "name": "click",
                "method": "onClick",
                "capture": false,
                "passive": false,
                "target": undefined
            }, {
                "name": "scroll",
                "method": "onScroll",
                "capture": false,
                "passive": true,
                "target": "window"
            }, {
                "name": "keydown",
                "method": "onKey",
                "capture": true,
                "passive": false,
                "target": "document"
            }, {
                "name": "touchstart",
                "method": "onTouch",
                "capture": false,
                "passive": false,
                "target": undefined
            }, {
                "name": "resize",
                "method": "onResize",
                "capture": false,
                "passive": true,
                "target": "body"
            }, {
                "name": "valueChanged",
                "method": "onMany",
                "capture": false,
                "passive": false,
                "target": undefined
            }, {
                "name": "Wheel",
                "method": "onMany",
                "capture": false,
                "passive": true,
                "target": undefined
            }],
        "events": [],
        "watchers": [],
        "doesExtend": false,
        "styles": [],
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
        "hasEvent": false,
        "hasLifecycle": false,
        "hasListener": true,
        "hasListenerTarget": true,
        "hasListenerTargetWindow": true,
        "hasListenerTargetDocument": true,
        "hasListenerTargetBody": true,
        "hasMember": false,
        "hasMethod": false,
        "hasMode": false,
        "hasModernPropertyDecls": false,
        "hasAttribute": false,
        "hasProp": false,
        "hasPropNumber": false,
        "hasPropBoolean": false,
        "hasPropString": false,
        "hasPropMutable": false,
        "hasReflect": false,
        "hasRenderFn": true,
        "hasSerializer": false,
        "hasSlot": false,
        "hasState": false,
        "hasStyle": false,
        "hasVdomAttribute": true,
        "hasVdomXlink": false,
        "hasVdomClass": false,
        "hasVdomFunctional": false,
        "hasVdomKey": true,
        "hasVdomListener": false,
        "hasVdomPropOrAttr": false,
        "hasVdomPropOrAttrPrefix": false,
        "hasVdomRef": false,
        "hasVdomRender": true,
        "hasVdomStyle": false,
        "hasVdomText": false,
        "hasSignalsImport": false,
        "hasWatchCallback": false,
        "isPlain": false,
        "isCssOnly": false,
        "htmlAttrNames": ["key"],
        "htmlTagNames": ["div"],
        "htmlParts": [],
        "htmlSlots": [],
        "isUpdateable": false,
        "dependents": [],
        "directDependents": [],
        "directDependencies": [],
        "hasPatchAll": false,
        "hasPatchChildren": false,
        "hasPatchClone": false,
        "hasPatchInsert": false
    }; }
};
//# sourceMappingURL=listen.js.map