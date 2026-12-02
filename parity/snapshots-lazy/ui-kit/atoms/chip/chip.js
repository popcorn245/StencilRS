import { registerInstance as __stencil_registerInstance, createEvent as __stencil_createEvent } from "@stencil/core/runtime/client/standalone";
import { h } from "@stencil/core/runtime/client/standalone";
import PopChipStyle0 from "./ui-kit/atoms/chip/chip.css?tag=pop-chip&encapsulation=scoped";
export const Chip = class {
    constructor(hostRef) {
        if (new.target === Chip)
            __stencil_registerInstance(this, hostRef);
        this.popChipSelect = __stencil_createEvent(this, "popChipSelect", 7);
        this.popChipRemove = __stencil_createEvent(this, "popChipRemove", 7);
    }
    value;
    color;
    selected = false;
    removable = false;
    popChipSelect;
    popChipRemove;
    handleClick() {
        this.popChipSelect.emit({ value: this.value });
    }
    handleRemove(e) {
        e.stopPropagation();
        this.popChipRemove.emit({ value: this.value });
    }
    render() {
        return (h("span", { key: '0', class: { chip: true, 'chip--selected': this.selected }, style: { '--chip-color': this.color }, onClick: () => this.handleClick() },
            h("slot", { key: '1' }),
            this.removable && (h("button", { key: '2', class: "chip-remove", onClick: (e) => this.handleRemove(e) }, "\u00D7"))));
    }
};
Chip.style = PopChipStyle0();
//# sourceMappingURL=chip.js.map