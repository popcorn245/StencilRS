import { transformTag as __stencil_transformTag, defineCustomElement as __stencil_defineCustomElement, HTMLElement } from "@stencil/core/runtime/client/standalone";
import { h } from "@stencil/core/runtime/client/standalone";
const ReservedEnd = class extends HTMLElement {
    constructor(registerHost) {
        super();
        if (registerHost !== false) {
            this.__registerHost();
        }
    }
    sEnd;
    render() {
        return h("div", { key: '0' }, String(this.sEnd));
    }
};
__stencil_defineCustomElement(ReservedEnd, [512, "reserved-end", {
        "sEnd": [4, "s-end"]
    }]);
//# sourceMappingURL=s-end.js.map