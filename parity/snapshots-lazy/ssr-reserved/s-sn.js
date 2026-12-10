import { registerInstance as __stencil_registerInstance } from "@stencil/core/runtime/client/standalone";
import { h } from "@stencil/core/runtime/client/standalone";
export const ReservedSn = class {
    constructor(hostRef) {
        if (new.target === ReservedSn)
            __stencil_registerInstance(this, hostRef);
    }
    sSn;
    render() {
        return h("div", { key: '0' }, this.sSn);
    }
};
//# sourceMappingURL=s-sn.js.map