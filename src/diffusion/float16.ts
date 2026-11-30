// ONNX float16 tensors use Uint16Array storage. Explicit conversion keeps the
// pipeline independent of whether the browser implements JavaScript Float16Array.
const scratch = new ArrayBuffer(4);
const floats = new Float32Array(scratch);
const words = new Uint32Array(scratch);

export function toFloat16(values: Float32Array): Uint16Array {
    const result = new Uint16Array(values.length);
    for (let i = 0; i < values.length; i++) {
        floats[0] = values[i];
        const bits = words[0];
        const sign = bits >>> 16 & 0x8000;
        const exponent = (bits >>> 23 & 255) - 127;
        const mantissa = bits & 0x7fffff;
        if (exponent > 15) result[i] = sign | 0x7c00 | (mantissa && exponent === 128 ? 0x200 : 0);
        else if (exponent < -25) result[i] = sign;
        else if (exponent < -14) {
            const shift = -exponent - 1;
            const significand = mantissa | 0x800000;
            const base = significand >>> shift;
            const remainder = significand & (2 ** shift - 1);
            const halfway = 2 ** (shift - 1);
            result[i] = sign | (base + (remainder > halfway || (remainder === halfway && (base & 1)) ? 1 : 0));
        } else {
            const base = (exponent + 15) * 1024 + (mantissa >>> 13);
            const remainder = mantissa & 8191;
            result[i] = sign | (base + (remainder > 4096 || (remainder === 4096 && (base & 1)) ? 1 : 0));
        }
    }
    return result;
}

export function fromFloat16(values: Uint16Array): Float32Array {
    const result = new Float32Array(values.length);
    for (let i = 0; i < values.length; i++) {
        const bits = values[i];
        const sign = bits & 0x8000 ? -1 : 1;
        const exponent = bits >>> 10 & 31;
        const fraction = bits & 1023;
        result[i] = exponent === 0 ? sign * fraction * 2 ** -24
            : exponent === 31 ? fraction ? NaN : sign * Infinity
                : sign * (1 + fraction / 1024) * 2 ** (exponent - 15);
    }
    return result;
}

// Newer browsers/runtime builds may return native Float16Array values rather
// than Uint16Array bit patterns. Decode only the latter.
export function floatTensorValues(values: ArrayLike<number>): Float32Array {
    return values instanceof Uint16Array ? fromFloat16(values) : Float32Array.from(values);
}
