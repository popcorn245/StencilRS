import { registerInstance as __stencil_registerInstance } from "@stencil/core/runtime/client/standalone";
import { h } from "@stencil/core/runtime/client/standalone";
export const ReservedOverride = class {
    constructor(hostRef) {
        if (new.target === ReservedOverride)
            __stencil_registerInstance(this, hostRef);
    }
    sId;
    variant;
    cId;
    sMode;
    render() {
        return h("div", { key: '0' },
            this.sId,
            this.variant,
            this.cId,
            this.sMode);
    }
};
//# sourceMappingURL=attribute-override.js.map