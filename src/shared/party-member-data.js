/*
 * party-member-data.js - port of PartyMemberData.vb
 *
 * Holds all state for one party member and doubles as the wire-format DTO.
 * toJson() produces exactly the bytes the .NET Framework client produces for
 * the same state; tryFromJson() accepts/rejects exactly what the .NET client's
 * JsonSerializer accepts/rejects.
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory(require('./dotnet-json'), require('./vb'));
    else root.PartyMemberData = factory(root.DotNetJson, root.VB);
})(typeof self !== 'undefined' ? self : this, function (DotNetJson, VB) {
    'use strict';

    // Declaration order of the public properties in PartyMemberData.vb = JSON order.
    const SCHEMA = [
        ['PlayerName', 'string'],
        ['IsInCombat', 'bool'],
        ['IsStunned', 'bool'],
        ['IsEncumbered', 'bool'],
        ['HealthPercent', 'double'],
        ['StaminaPercent', 'double'],
        ['WaterPercent', 'double'],
        ['FoodPercent', 'double'],
        ['FavorPercent', 'double'],
        ['FavorEnabled', 'bool'],
        ['ActionBarVisible', 'bool'],
        ['ActionPercent', 'double'],
        ['ActionLabel', 'string'],
        ['NumpadValues', 'int[]'],
        ['SelectedNumpadKey', 'int'],
        ['CombatStance', 'int'],
        ['ShelterDirection', 'int'],
        ['CooldownActive', 'bool'],
        ['CooldownTotalMs', 'int'],
        ['CooldownRemainingMs', 'int'],
    ];

    function clamp01(v) {
        if (Number.isNaN(v)) return 0.0;
        if (v < 0.0) return 0.0;
        if (v > 1.0) return 1.0;
        return v;
    }

    function normalizeNumpad(src) {
        const out = new Array(9).fill(0);
        if (!src) return out;
        const n = Math.min(src.length, 9);
        for (let i = 0; i < n; i++) out[i] = src[i];
        return out;
    }


    /** String.TrimStart() - trims every Char.IsWhiteSpace code unit. */
    function isNetWhiteSpace(c) {
        return (c >= 0x09 && c <= 0x0D) || c === 0x20 || c === 0x85 || c === 0xA0 || c === 0x1680 ||
            (c >= 0x2000 && c <= 0x200A) || c === 0x2028 || c === 0x2029 || c === 0x202F || c === 0x205F || c === 0x3000;
    }
    function trimStartNet(s) {
        let i = 0;
        while (i < s.length && isNetWhiteSpace(s.charCodeAt(i))) i++;
        return s.slice(i);
    }

    /** VB Integer arithmetic wraps? No - VB checks overflow; Int32 fields stay in range by construction. */
    function int32(v) { return v | 0; }

    class PartyMemberData {
        constructor() {
            this.PlayerName = 'Player';
            this.IsInCombat = false;
            this.IsStunned = false;
            this.IsEncumbered = false;
            this.HealthPercent = 1.0;
            this.StaminaPercent = 1.0;
            this.WaterPercent = 1.0;
            this.FoodPercent = 1.0;
            this.FavorPercent = 1.0;
            this.FavorEnabled = false;
            this.ActionBarVisible = false;
            this.ActionPercent = 0.0;
            this.ActionLabel = 'Action';
            this.NumpadValues = new Array(9).fill(0);
            this.SelectedNumpadKey = 0;
            this.CombatStance = 0;
            this.ShelterDirection = 0;
            this.CooldownActive = false;
            this.CooldownTotalMs = 0;
            this.CooldownRemainingMs = 0;
        }

        toJson() {
            return DotNetJson.serialize(this, SCHEMA);
        }

        static fromJson(json) {
            if (json === null || json === undefined || String(json).trim() === '') {
                const e = new Error('JSON string is null or empty. (Parameter \'json\')'); e.name = 'ArgumentException'; throw e;
            }
            const assigned = DotNetJson.deserialize(json, SCHEMA, VB.upperInvariantSimple);
            if (assigned === null) throw new DotNetJson.JsonException('Deserialized payload was null.');
            const result = new PartyMemberData();
            for (const [name, value] of assigned) result[name] = value;
            PartyMemberData.sanitize(result);
            return result;
        }

        static tryFromJson(json) {
            if (json === null || json === undefined || String(json).trim() === '') return null;
            const trimmed = trimStartNet(String(json));
            if (trimmed.length === 0 || trimmed[0] !== '{') return null;
            try { return PartyMemberData.fromJson(json); }
            catch (_) { return null; }
        }

        updateFrom(other) {
            if (!other) return;
            if (other.PlayerName !== null && other.PlayerName !== undefined && other.PlayerName !== '') this.PlayerName = other.PlayerName;
            this.IsInCombat = other.IsInCombat;
            this.IsStunned = other.IsStunned;
            this.IsEncumbered = other.IsEncumbered;
            this.HealthPercent = clamp01(other.HealthPercent);
            this.StaminaPercent = clamp01(other.StaminaPercent);
            this.WaterPercent = clamp01(other.WaterPercent);
            this.FoodPercent = clamp01(other.FoodPercent);
            this.FavorPercent = clamp01(other.FavorPercent);
            this.FavorEnabled = other.FavorEnabled;
            this.ActionBarVisible = other.ActionBarVisible;
            this.ActionPercent = clamp01(other.ActionPercent);
            if (other.ActionLabel !== null && other.ActionLabel !== undefined && other.ActionLabel !== '') this.ActionLabel = other.ActionLabel;
            const incomingPad = normalizeNumpad(other.NumpadValues);
            if (!this.NumpadValues || this.NumpadValues.length !== incomingPad.length) this.NumpadValues = incomingPad;
            else for (let i = 0; i < incomingPad.length; i++) this.NumpadValues[i] = incomingPad[i];
            this.SelectedNumpadKey = other.SelectedNumpadKey;
            this.CombatStance = Math.max(0, Math.min(3, other.CombatStance));
            this.ShelterDirection = Math.max(0, Math.min(4, other.ShelterDirection));
            this.CooldownActive = other.CooldownActive;
            this.CooldownTotalMs = Math.max(0, other.CooldownTotalMs);
            this.CooldownRemainingMs = Math.max(0, other.CooldownRemainingMs);
        }

        clone() { const c = new PartyMemberData(); c.updateFrom(this); return c; }

        static sanitize(d) {
            if (!d) return;
            if (d.PlayerName === null || d.PlayerName === '') d.PlayerName = 'Player';
            if (d.ActionLabel === null) d.ActionLabel = 'Action';
            d.HealthPercent = clamp01(d.HealthPercent);
            d.StaminaPercent = clamp01(d.StaminaPercent);
            d.WaterPercent = clamp01(d.WaterPercent);
            d.FoodPercent = clamp01(d.FoodPercent);
            d.FavorPercent = clamp01(d.FavorPercent);
            d.ActionPercent = clamp01(d.ActionPercent);
            d.CooldownTotalMs = Math.max(0, d.CooldownTotalMs);
            d.CooldownRemainingMs = Math.max(0, d.CooldownRemainingMs);
            d.NumpadValues = normalizeNumpad(d.NumpadValues);
            d.CombatStance = Math.max(0, Math.min(3, d.CombatStance));
            d.ShelterDirection = Math.max(0, Math.min(4, d.ShelterDirection));
        }

        /** Plain snapshot for IPC to the renderer. */
        toPlain() {
            const o = {};
            for (const [k] of SCHEMA) o[k] = Array.isArray(this[k]) ? this[k].slice() : this[k];
            return o;
        }
    }

    PartyMemberData.SCHEMA = SCHEMA;
    PartyMemberData.clamp01 = clamp01;
    PartyMemberData.int32 = int32;
    return PartyMemberData;
});
