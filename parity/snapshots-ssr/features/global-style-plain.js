import { registerInstance as __stencil_registerInstance } from "@stencil/core/runtime/server";
export class GlobalStylePlainCmp {
    constructor(hostRef) {
        if (new.target === GlobalStylePlainCmp)
            __stencil_registerInstance(this, hostRef);
    }
    static get originalGlobalStyleUrl() { return "./global-style-plain.scss"; }
    static get globalStyle() { return "c { color: green }"; }
    static get cmpMeta() { return {
        "$flags$": 0,
        "$tagName$": "global-style-plain-cmp",
        "$members$": undefined,
        "$listeners$": undefined,
        "$lazyBundleId$": "-",
        "$attrsToReflect$": []
    }; }
}
//# sourceMappingURL=global-style-plain.js.map