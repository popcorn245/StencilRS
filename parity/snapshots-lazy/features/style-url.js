import { registerInstance as __stencil_registerInstance } from "@stencil/core/runtime/client/standalone";
import { h } from "@stencil/core/runtime/client/standalone";
import StyleUrlCmpStyle0 from "./features/style-url.scss?tag=style-url-cmp";
export const StyleUrlCmp = class {
    constructor(hostRef) {
        if (new.target === StyleUrlCmp)
            __stencil_registerInstance(this, hostRef);
    }
    render() {
        return h("div", { key: '0' }, "styled");
    }
};
StyleUrlCmp.style = StyleUrlCmpStyle0();
//# sourceMappingURL=style-url.js.map