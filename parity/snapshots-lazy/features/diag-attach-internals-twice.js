import { registerInstance as __stencil_registerInstance } from "@stencil/core/runtime/client/standalone";
import { h } from "@stencil/core/runtime/client/standalone";
export const DiagAttachInternalsTwice = class {
    constructor(hostRef) {
        if (new.target === DiagAttachInternalsTwice)
            __stencil_registerInstance(this, hostRef);
    }
    first;
    second;
    render() {
        return h("p", { key: '0' });
    }
};
//# sourceMappingURL=diag-attach-internals-twice.js.map