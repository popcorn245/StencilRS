import { proxyCustomElement as __stencil_proxyCustomElement } from "@stencil/core/runtime/client/standalone";
import { h, Mixin } from "@stencil/core/runtime/client/standalone";
import { NotExported } from './bases/plain-base';
import { byReference } from './bases/factories';
export const CmpExtendsMissing = class extends Mixin(NotExported, byReference) {
    constructor(registerHost) {
        super(...arguments);
        if (registerHost !== false) {
            this.__registerHost();
        }
    }
    render() {
        return h("hr", { key: '0' });
    }
};
__stencil_proxyCustomElement(CmpExtendsMissing, [0, "cmp-extends-missing"]);
//# sourceMappingURL=cmp-extends-missing.js.map