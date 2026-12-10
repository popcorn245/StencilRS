import { registerInstance as __stencil_registerInstance } from "@stencil/core/runtime/client/standalone";
import { h } from "@stencil/core/runtime/client/standalone";
export const ReservedEnd = class {
    constructor(hostRef) {
        if (new.target === ReservedEnd)
            __stencil_registerInstance(this, hostRef);
    }
    sEnd;
    render() {
        return h("div", { key: '0' }, String(this.sEnd));
    }
};
//# sourceMappingURL=s-end.js.map