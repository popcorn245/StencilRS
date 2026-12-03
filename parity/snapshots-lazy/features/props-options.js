import { registerInstance as __stencil_registerInstance } from "@stencil/core/runtime/client/standalone";
import { h } from "@stencil/core/runtime/client/standalone";
export const PropsOptions = class {
    constructor(hostRef) {
        if (new.target === PropsOptions)
            __stencil_registerInstance(this, hostRef);
    }
    reflected;
    mutated;
    both;
    renamed;
    upper;
    noAttribute;
    firstName;
    value2;
    required;
    optional;
    mode;
    complexReflect;
    render() {
        return h("div", { key: '0' }, this.firstName);
    }
};
//# sourceMappingURL=props-options.js.map