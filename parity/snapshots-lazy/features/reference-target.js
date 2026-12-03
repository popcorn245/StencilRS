import { registerInstance as __stencil_registerInstance } from "@stencil/core/runtime/client/standalone";
import { h } from "@stencil/core/runtime/client/standalone";
export const ReferenceTarget = class {
    constructor(hostRef) {
        if (new.target === ReferenceTarget)
            __stencil_registerInstance(this, hostRef);
    }
    render() {
        return h("input", { key: '0', id: "inner" });
    }
    static get delegatesFocus() { return true; }
    static get referenceTarget() { return "inner"; }
};
//# sourceMappingURL=reference-target.js.map