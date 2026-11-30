/*
 * winforms-model.js
 * ===========================================================================
 * Minimal models of the WinForms controls WurmShare uses, reproducing the
 * event semantics the VB code depends on (and its quirks):
 *   - setting a property to its current value raises no event
 *   - CheckBox.Checked / RadioButton.Checked raise CheckedChanged
 *   - RadioButton.Checked = True first un-checks its siblings (each raising
 *     its own CheckedChanged), THEN raises its own CheckedChanged - exactly
 *     RadioButton.PerformAutoUpdates order in the .NET Framework
 *   - NumericUpDown.Value throws ArgumentOutOfRangeException outside
 *     [Minimum, Maximum]; user edits are constrained; ValueChanged on change
 *   - TextBox.Text raises TextChanged
 *   - RichTextBox keeps coloured runs; AppendText uses the insertion colour
 * Every property change is reported through `onChange(name, prop, value)` so
 * the renderer can mirror it.
 * ===========================================================================
 */
'use strict';
const { formatDecimalF0 } = require('../shared/vb');

class ControlModel {
    constructor(form, name, props) {
        this.form = form;
        this.name = name;
        this.handlers = {};
        this._visible = props.Visible === undefined ? true : props.Visible;
        this._text = props.Text === undefined ? '' : props.Text;
        this.parentName = null;
    }
    on(evt, fn) { (this.handlers[evt] = this.handlers[evt] || []).push(fn); }
    raise(evt, ...args) { for (const fn of this.handlers[evt] || []) fn(this, ...args); }
    changed(prop, value) { this.form._changed(this.name, prop, value); }

    get Visible() { return this._visible; }
    set Visible(v) { v = !!v; if (v === this._visible) return; this._visible = v; this.changed('Visible', v); this.raise('VisibleChanged'); }
    get Text() { return this._text; }
    set Text(v) {
        v = v === null || v === undefined ? '' : String(v);
        if (v === this._text) return;
        this._text = v; this.changed('Text', v); this.raise('TextChanged');
    }
}

class TextBoxModel extends ControlModel {}
class LabelModel extends ControlModel {}
class ButtonModel extends ControlModel {
    performClick() { this.raise('Click'); }
}

class CheckBoxModel extends ControlModel {
    constructor(form, name, props) { super(form, name, props); this._checked = !!props.Checked; }
    get Checked() { return this._checked; }
    set Checked(v) {
        v = !!v;
        if (v === this._checked) return;
        this._checked = v;
        this.changed('Checked', v);
        this.raise('CheckedChanged');
    }
    userClick() { this.Checked = !this._checked; this.raise('Click'); }
}

class RadioButtonModel extends ControlModel {
    constructor(form, name, props) { super(form, name, props); this._checked = !!props.Checked; }
    get Checked() { return this._checked; }
    set Checked(v) {
        v = !!v;
        if (v === this._checked) return;
        this._checked = v;
        this.changed('Checked', v);
        // PerformAutoUpdates: un-check auto-check siblings in the same parent
        if (v) {
            for (const sib of this.form.siblingsOf(this)) {
                if (sib !== this && sib instanceof RadioButtonModel && sib.Checked) sib.Checked = false;
            }
        }
        this.raise('CheckedChanged');
    }
    userClick() { this.Checked = true; this.raise('Click'); }
}

class NumericUpDownModel extends ControlModel {
    constructor(form, name, props) {
        super(form, name, props);
        this.Minimum = props.Minimum === undefined ? 0 : props.Minimum;
        this.Maximum = props.Maximum === undefined ? 100 : props.Maximum;
        this.Increment = 1;
        this._value = props.Value === undefined ? 0 : props.Value;
        this._text = formatDecimalF0(this._value);
    }
    get Value() { return this._value; }
    set Value(v) {
        v = Number(v);
        if (v !== this._value) {
            if (v < this.Minimum || v > this.Maximum) {
                const e = new Error(`Value of '${v}' is not valid for 'Value'. 'Value' should be between 'Minimum' and 'Maximum'.\r\nParameter name: Value`);
                e.name = 'ArgumentOutOfRangeException';
                throw e;
            }
            this._value = v;
            this.raise('ValueChanged');
        }
        this._setDisplay();
    }
    _setDisplay() {
        const t = formatDecimalF0(this._value);
        if (t !== this._text) this._text = t;
        this.changed('Value', this._value);
        this.changed('Text', this._text);
    }
    constrain(v) { return Math.min(this.Maximum, Math.max(this.Minimum, v)); }
    userUp() { this.Value = this.constrain(this._value + this.Increment); }
    userDown() { this.Value = this.constrain(this._value - this.Increment); }
    /** ValidateEditText / ParseEditText: invalid text reverts, out-of-range is clamped. */
    userCommitText(text) {
        const t = String(text).trim();
        if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(t)) this.Value = this.constrain(parseFloat(t));
        else this._setDisplay();
    }
}

class PanelModel extends ControlModel {
    constructor(form, name, props) {
        super(form, name, props);
        const loc = props.Location || { x: 0, y: 0 };
        const size = props.Size || { w: 0, h: 0 };
        this._x = loc.x; this._y = loc.y; this._w = size.w; this._h = size.h;
        this._backColor = props.BackColor || null;
    }
    get Left() { return this._x; } set Left(v) { this.setLocation(v, this._y); }
    get Top() { return this._y; } set Top(v) { this.setLocation(this._x, v); }
    get Width() { return this._w; } set Width(v) { this.setSize(v, this._h); }
    get Height() { return this._h; } set Height(v) { this.setSize(this._w, v); }
    get Location() { return { x: this._x, y: this._y }; }
    get Size() { return { w: this._w, h: this._h }; }
    setLocation(x, y) {
        x = Math.trunc(x); y = Math.trunc(y);
        if (x === this._x && y === this._y) return;
        this._x = x; this._y = y; this.changed('Location', { x, y });
    }
    setSize(w, h) {
        w = Math.max(0, Math.trunc(w)); h = Math.max(0, Math.trunc(h));   // Control clamps negatives to 0
        if (w === this._w && h === this._h) return;
        this._w = w; this._h = h; this.changed('Size', { w, h }); this.raise('Resize');
    }
    get BackColor() { return this._backColor; }
    set BackColor(c) { this._backColor = c; this.changed('BackColor', c); }
}

/** RichTextBox with colour runs; only the operations WurmShare performs. */
class RichTextBoxModel extends ControlModel {
    constructor(form, name, props) {
        super(form, name, props);
        this.foreColor = props.ForeColor;
        this.runs = [];                 // [{text, color}]
        this.insertionColor = null;     // null = ForeColor
    }
    get Text() { return this.runs.map(r => r.text).join(''); }
    set Text(v) {
        // Assigning Text replaces content with default formatting; caret -> start.
        this.runs = v ? [{ text: String(v), color: null }] : [];
        this.insertionColor = null;
        this.changed('Runs', { runs: this.runs, scroll: 'top' });
    }
    get TextLength() { return this.Text.length; }
    appendText(text) {
        if (!text) return;
        const color = this.insertionColor;
        const last = this.runs[this.runs.length - 1];
        if (last && last.color === color) last.text += text; else this.runs.push({ text, color });
        this.changed('Append', { text, color });
    }
    scrollToCaret() { this.changed('Scroll', 'bottom'); }
    setInsertionColor(c) { this.insertionColor = c; }
    /** User edited the box in the UI: adopt the edited plain text (as WinForms would). */
    userSetPlainText(text) { this.runs = text ? [{ text, color: this.insertionColor }] : []; }
}

const TYPE_MAP = {
    TextBox: TextBoxModel, Label: LabelModel, Button: ButtonModel, CheckBox: CheckBoxModel,
    RadioButton: RadioButtonModel, NumericUpDown: NumericUpDownModel, Panel: PanelModel,
    BorderPanel: PanelModel, GroupBox: PanelModel, RichTextBox: RichTextBoxModel,
};

class FormModel {
    /** @param layout parsed layout.json */
    constructor(layout, onChange) {
        this.layout = layout;
        this.onChange = onChange || (() => {});
        this.controls = {};
        this.suspend = 0;
        const parentOf = {};
        for (const [name, c] of Object.entries(layout.controls)) for (const ch of c.children) parentOf[ch] = name;
        // Instantiate in designer creation order; then apply designer property
        // assignments in the order they appear (this is when the VB "Handles"
        // events would already fire - see overlay.attachDesignerEvents).
        for (const name of layout.creationOrder) {
            const c = layout.controls[name];
            const Cls = TYPE_MAP[c.type];
            if (!Cls) continue;
            const props = Object.assign({}, c.props);
            const m = new Cls(this, name, props);
            m.parentName = parentOf[name] || null;
            m.type = c.type;
            this.controls[name] = m;
        }
    }
    get(name) { return this.controls[name]; }
    siblingsOf(ctrl) {
        const parent = this.layout.controls[ctrl.parentName];
        return parent ? parent.children.map(n => this.controls[n]).filter(Boolean) : [];
    }
    _changed(name, prop, value) { if (!this.suspend) this.onChange(name, prop, value); }

    /** Snapshot of the dynamic state of every control (sent to new renderers). */
    snapshot() {
        const out = {};
        for (const [name, m] of Object.entries(this.controls)) {
            const s = { Visible: m.Visible };
            if (m instanceof RichTextBoxModel) s.Runs = { runs: m.runs, scroll: 'bottom' };
            else s.Text = m._text;
            if ('_checked' in m) s.Checked = m._checked;
            if (m instanceof NumericUpDownModel) s.Value = m.Value;
            if (m instanceof PanelModel) { s.Location = m.Location; s.Size = m.Size; s.BackColor = m.BackColor; }
            out[name] = s;
        }
        return out;
    }
}

module.exports = {
    FormModel, ControlModel, TextBoxModel, LabelModel, ButtonModel, CheckBoxModel,
    RadioButtonModel, NumericUpDownModel, PanelModel, RichTextBoxModel,
};
