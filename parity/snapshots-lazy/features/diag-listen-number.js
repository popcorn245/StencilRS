import { registerInstance as __stencil_registerInstance } from "@stencil/core/runtime/client/standalone";
import { h } from "@stencil/core/runtime/client/standalone";
const NUM = 3;
export const Diag = class {
    constructor(hostRef) {
        if (new.target === Diag)
            __stencil_registerInstance(this, hostRef);
    }
    value;
    onValue() { }
    render() {
        return h("div", { key: '0' });
    }
};
//# sourceMappingURL=diag-listen-number.js.map