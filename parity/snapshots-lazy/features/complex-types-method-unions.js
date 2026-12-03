import { registerInstance as __stencil_registerInstance, createEvent as __stencil_createEvent } from "@stencil/core/runtime/client/standalone";
import { h } from "@stencil/core/runtime/client/standalone";
export const MThree = class {
    constructor(hostRef) {
        if (new.target === MThree)
            __stencil_registerInstance(this, hostRef);
        this.e1 = __stencil_createEvent(this, "e1", 7);
    }
    async c1(y) { }
    async c2(y) { }
    async c3(y, z, w, v) { return null; }
    e1;
    render() { return h("div", { key: '0' }); }
};
//# sourceMappingURL=complex-types-method-unions.js.map