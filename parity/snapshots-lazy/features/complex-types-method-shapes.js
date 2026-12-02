import { registerInstance as __stencil_registerInstance } from "@stencil/core/runtime/client/standalone";
import { h } from "@stencil/core/runtime/client/standalone";
export const MTwo = class {
    constructor(hostRef) {
        if (new.target === MTwo)
            __stencil_registerInstance(this, hostRef);
    }
    async b1(x, y, z = null) { return null; }
    async b2(x, y, z, w, f) { return null; }
    async b3(x, y, z, w, v, u) { }
    async b4(a, b, c, d) { }
    async b5(a) { }
    async b6(a, b, c) { }
    async b7(a, b, c, d) { }
    async b8({ a, b }, [c]) { }
    async b9() { return null; }
    render() { return h("div", { key: '0' }); }
};
//# sourceMappingURL=complex-types-method-shapes.js.map