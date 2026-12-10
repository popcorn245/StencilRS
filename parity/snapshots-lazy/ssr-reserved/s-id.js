import { registerInstance as __stencil_registerInstance } from "@stencil/core/runtime/client/standalone";
import { h } from "@stencil/core/runtime/client/standalone";
export const ReservedId = class {
    constructor(hostRef) {
        if (new.target === ReservedId)
            __stencil_registerInstance(this, hostRef);
    }
    sId;
    render() {
        return h("div", { key: '0' }, this.sId);
    }
};
//# sourceMappingURL=s-id.js.map