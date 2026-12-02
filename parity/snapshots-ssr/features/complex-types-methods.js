import { registerInstance as __stencil_registerInstance } from "@stencil/core/runtime/server";
import { h } from "@stencil/core/runtime/server";
export var Color;
(function (Color) {
    Color[Color["Red"] = 0] = "Red";
    Color[Color["Green"] = 1] = "Green";
})(Color || (Color = {}));
export class MOne {
    constructor(hostRef) {
        if (new.target === MOne)
            __stencil_registerInstance(this, hostRef);
    }
    async a1(x, y, ...rest) { }
    async a2(opts, cb) { return null; }
    async a3(m, c, p, arr, ro) { return null; }
    async a4(x = 5, y = 'a', z = 'x') { return []; }
    async a5() { return null; }
    async a6(t, u, v) { return null; }
    async a7(f, g) { return null; }
    a8() { return null; }
    async a9() { }
    async a10() { return 1; }
    a11() { }
    async a12(x, y, z, w) { }
    async a13(x, y, z) { }
    async a14(x, y) { }
    render() { return h("div", { key: '0' }); }
    static get cmpMeta() { return {
        "$flags$": 0,
        "$tagName$": "m-one",
        "$members$": {
            "a1": [64],
            "a2": [64],
            "a3": [64],
            "a4": [64],
            "a5": [64],
            "a6": [64],
            "a7": [64],
            "a8": [64],
            "a9": [64],
            "a10": [64],
            "a11": [64],
            "a12": [64],
            "a13": [64],
            "a14": [64]
        },
        "$listeners$": undefined,
        "$lazyBundleId$": "-",
        "$attrsToReflect$": []
    }; }
}
//# sourceMappingURL=complex-types-methods.js.map