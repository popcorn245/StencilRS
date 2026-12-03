import { registerInstance as __stencil_registerInstance } from "@stencil/core/runtime/client/standalone";
import { h } from "@stencil/core/runtime/client/standalone";
export const AliasedCmp = class {
    constructor(hostRef) {
        if (new.target === AliasedCmp)
            __stencil_registerInstance(this, hostRef);
    }
    label;
    on = false;
    render() {
        return h("div", { key: '0' }, this.label);
    }
};
//# sourceMappingURL=aliased-imports.js.map