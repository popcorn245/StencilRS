import { registerInstance as __stencil_registerInstance } from "@stencil/core/runtime/client/standalone";
export const GlobalStylePlainCmp = class {
    constructor(hostRef) {
        if (new.target === GlobalStylePlainCmp)
            __stencil_registerInstance(this, hostRef);
    }
    static get originalGlobalStyleUrl() { return "./global-style-plain.scss"; }
    static get globalStyle() { return "c { color: green }"; }
};
//# sourceMappingURL=global-style-plain.js.map