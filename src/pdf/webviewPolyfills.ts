// Feature-detected ES2025/ES2026 polyfills required by pdfjs-dist v6 on older
// Windows WebView2 runtimes. Completely no-op on engines (like Linux WebKitGTK)
// that already implement these APIs natively.

let applied = false

const u8Proto = Uint8Array.prototype as any
const u8Ctor = Uint8Array as any

if (typeof u8Proto.toHex !== 'function') {
    applied = true
    Object.defineProperty(u8Proto, 'toHex', {
        configurable: true,
        writable: true,
        value: function toHex(this: Uint8Array): string {
            let out = ''
            for (let i = 0; i < this.length; i++) {
                out += this[i].toString(16).padStart(2, '0')
            }
            return out
        },
    })
}

if (typeof u8Ctor.fromHex !== 'function') {
    applied = true
    Object.defineProperty(u8Ctor, 'fromHex', {
        configurable: true,
        writable: true,
        value: function fromHex(str: string): Uint8Array {
            if (typeof str !== 'string' || str.length % 2 !== 0) {
                throw new SyntaxError('Invalid hex string')
            }
            const out = new Uint8Array(str.length / 2)
            for (let i = 0; i < out.length; i++) {
                const byte = Number.parseInt(str.slice(i * 2, i * 2 + 2), 16)
                if (Number.isNaN(byte)) throw new SyntaxError('Invalid hex string')
                out[i] = byte
            }
            return out
        },
    })
}

if (typeof u8Proto.toBase64 !== 'function') {
    applied = true
    Object.defineProperty(u8Proto, 'toBase64', {
        configurable: true,
        writable: true,
        value: function toBase64(
            this: Uint8Array,
            options?: { alphabet?: 'base64' | 'base64url'; omitPadding?: boolean }
        ): string {
            let binary = ''
            const chunk = 0x8000
            for (let i = 0; i < this.length; i += chunk) {
                binary += String.fromCharCode(...this.subarray(i, i + chunk))
            }
            let b64 = btoa(binary)
            if (options?.alphabet === 'base64url') {
                b64 = b64.replace(/\+/g, '-').replace(/\//g, '_')
            }
            if (options?.omitPadding) {
                b64 = b64.replace(/=+$/, '')
            }
            return b64
        },
    })
}

if (typeof u8Ctor.fromBase64 !== 'function') {
    applied = true
    Object.defineProperty(u8Ctor, 'fromBase64', {
        configurable: true,
        writable: true,
        value: function fromBase64(
            str: string,
            options?: { alphabet?: 'base64' | 'base64url' }
        ): Uint8Array {
            let normalized = str.replace(/[\t\n\f\r ]+/g, '')
            if (options?.alphabet === 'base64url') {
                normalized = normalized.replace(/-/g, '+').replace(/_/g, '/')
            }
            while (normalized.length % 4 !== 0) normalized += '='
            const binary = atob(normalized)
            const out = new Uint8Array(binary.length)
            for (let i = 0; i < binary.length; i++) {
                out[i] = binary.charCodeAt(i)
            }
            return out
        },
    })
}

const mapProto = Map.prototype as any
if (typeof mapProto.getOrInsert !== 'function') {
    applied = true
    Object.defineProperty(mapProto, 'getOrInsert', {
        configurable: true,
        writable: true,
        value: function getOrInsert<K, V>(this: Map<K, V>, key: K, defaultValue: V): V {
            if (this.has(key)) return this.get(key) as V
            this.set(key, defaultValue)
            return defaultValue
        },
    })
}
if (typeof mapProto.getOrInsertComputed !== 'function') {
    applied = true
    Object.defineProperty(mapProto, 'getOrInsertComputed', {
        configurable: true,
        writable: true,
        value: function getOrInsertComputed<K, V>(
            this: Map<K, V>,
            key: K,
            callback: (key: K) => V
        ): V {
            if (this.has(key)) return this.get(key) as V
            const val = callback(key)
            this.set(key, val)
            return val
        },
    })
}

const weakMapProto = WeakMap.prototype as any
if (typeof weakMapProto.getOrInsert !== 'function') {
    applied = true
    Object.defineProperty(weakMapProto, 'getOrInsert', {
        configurable: true,
        writable: true,
        value: function getOrInsert<K extends WeakKey, V>(
            this: WeakMap<K, V>,
            key: K,
            defaultValue: V
        ): V {
            if (this.has(key)) return this.get(key) as V
            this.set(key, defaultValue)
            return defaultValue
        },
    })
}
if (typeof weakMapProto.getOrInsertComputed !== 'function') {
    applied = true
    Object.defineProperty(weakMapProto, 'getOrInsertComputed', {
        configurable: true,
        writable: true,
        value: function getOrInsertComputed<K extends WeakKey, V>(
            this: WeakMap<K, V>,
            key: K,
            callback: (key: K) => V
        ): V {
            if (this.has(key)) return this.get(key) as V
            const val = callback(key)
            this.set(key, val)
            return val
        },
    })
}

const mathObj = Math as any
if (typeof mathObj.sumPrecise !== 'function') {
    applied = true
    Object.defineProperty(mathObj, 'sumPrecise', {
        configurable: true,
        writable: true,
        value: function sumPrecise(items: Iterable<number>): number {
            let sum = -0
            for (const x of items) {
                if (typeof x !== 'number') {
                    throw new TypeError('Math.sumPrecise requires numbers')
                }
                if (Number.isNaN(x)) return Number.NaN
                sum += x
            }
            return sum
        },
    })
}

const promiseCtor = Promise as any
if (typeof promiseCtor.withResolvers !== 'function') {
    applied = true
    Object.defineProperty(promiseCtor, 'withResolvers', {
        configurable: true,
        writable: true,
        value: function withResolvers<T>() {
            let resolve!: (value: T | PromiseLike<T>) => void
            let reject!: (reason?: unknown) => void
            const promise = new Promise<T>((res, rej) => {
                resolve = res
                reject = rej
            })
            return { promise, resolve, reject }
        },
    })
}

export const appliedWebviewPolyfills = applied
