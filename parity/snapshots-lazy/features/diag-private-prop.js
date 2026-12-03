import { registerInstance as __stencil_registerInstance } from "@stencil/core/runtime/client/standalone";
import { h } from "@stencil/core/runtime/client/standalone";
export const DiagPrivateProp = class {
    constructor(hostRef) {
        if (new.target === DiagPrivateProp)
            __stencil_registerInstance(this, hostRef);
    }
    secret;
    render() {
        return h("div", { key: '0' });
    }
};
//# sourceMappingURL=diag-private-prop.js.map