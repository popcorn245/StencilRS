import { registerInstance as __stencil_registerInstance } from "@stencil/core/runtime/client/standalone";
export const PlainCmp = class {
    constructor(hostRef) {
        if (new.target === PlainCmp)
            __stencil_registerInstance(this, hostRef);
    }
    greeting = 'hello';
    render() {
        return this.greeting;
    }
};
//# sourceMappingURL=plain.js.map