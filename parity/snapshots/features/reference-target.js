import { transformTag as __stencil_transformTag, defineCustomElement as __stencil_defineCustomElement, HTMLElement } from "@stencil/core/runtime/client/standalone";
import { h } from "@stencil/core/runtime/client/standalone";
const ReferenceTarget = class extends HTMLElement {
    constructor(registerHost) {
        super();
        if (registerHost !== false) {
            this.__registerHost();
        }
        this.__attachShadow();
    }
    render() {
        return h("input", { key: '0', id: "inner" });
    }
    static get delegatesFocus() { return true; }
    static get referenceTarget() { return "inner"; }
};
__stencil_defineCustomElement(ReferenceTarget, [17, "reference-target", undefined, undefined, undefined, undefined, undefined, "inner"]);
//# sourceMappingURL=reference-target.js.map