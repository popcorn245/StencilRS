import { registerInstance as __stencil_registerInstance } from "@stencil/core/runtime/client/standalone";
import { h } from "@stencil/core/runtime/client/standalone";
export const ScopedCmp = class {
    constructor(hostRef) {
        if (new.target === ScopedCmp)
            __stencil_registerInstance(this, hostRef);
    }
    render() {
        return h("slot", { key: '0' });
    }
};
//# sourceMappingURL=encapsulation-scoped.js.map