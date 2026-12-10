import { transformTag as __stencil_transformTag, defineCustomElement as __stencil_defineCustomElement, HTMLElement } from "@stencil/core/runtime/client/standalone";
import { h } from "@stencil/core/runtime/client/standalone";
const ReservedId = class extends HTMLElement {
    constructor(registerHost) {
        super();
        if (registerHost !== false) {
            this.__registerHost();
        }
    }
    sId;
    render() {
        return h("div", { key: '0' }, this.sId);
    }
};
__stencil_defineCustomElement(ReservedId, [512, "reserved-id", {
        "sId": [1, "s-id"]
    }]);
//# sourceMappingURL=s-id.js.map