import { registerInstance as __stencil_registerInstance, createEvent as __stencil_createEvent } from "@stencil/core/runtime/server";
import { h } from "@stencil/core/runtime/server";
export class TOne {
    constructor(hostRef) {
        if (new.target === TOne)
            __stencil_registerInstance(this, hostRef);
        this.ev1 = __stencil_createEvent(this, "ev1", 7);
        this.ev2 = __stencil_createEvent(this, "ev2", 7);
        this.ev3 = __stencil_createEvent(this, "ev3", 7);
        this.ev4 = __stencil_createEvent(this, "ev4", 7);
    }
    f1;
    f2;
    f3;
    f4;
    f5;
    f6;
    f7;
    f8;
    f9;
    f10;
    f11;
    f12;
    f13;
    f14;
    f15;
    f16;
    f18;
    f19;
    ev1;
    ev2;
    ev3;
    ev4;
    render() { return h("div", { key: '0' }); }
    static get cmpMeta() { return {
        "$flags$": 512,
        "$tagName$": "t-one",
        "$members$": {
            "f1": [16],
            "f2": [16],
            "f3": [16],
            "f4": [16],
            "f5": [16],
            "f6": [16],
            "f7": [8, "f-7"],
            "f8": [8, "f-8"],
            "f9": [2, "f-9"],
            "f10": [16],
            "f11": [16],
            "f12": [16],
            "f13": [16],
            "f14": [8, "f-1-4"],
            "f15": [8, "f-1-5"],
            "f16": [1, "f-1-6"],
            "f18": [16],
            "f19": [16]
        },
        "$listeners$": undefined,
        "$lazyBundleId$": "-",
        "$attrsToReflect$": []
    }; }
}
//# sourceMappingURL=complex-types-props.js.map