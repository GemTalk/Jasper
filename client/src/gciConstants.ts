// OOP tag bits (from gcioop.ht)
export const OOP_NUM_TAG_BITS = 3;
export const OOP_TAG_SMALLINT = 0x2;
export const OOP_TAG_SMALLDOUBLE = 0x6;
export const OOP_TAG_SPECIAL = 0x4;
export const OOP_TAG_POM_OOP = 0x1;

// Well-known OOP values (from gcioop.ht)
export const OOP_ILLEGAL = 0x01n;
export const OOP_NIL = 0x14n;
export const OOP_FALSE = 0x0cn;
export const OOP_TRUE = 0x10cn;
export const OOP_ASCII_NUL = 0x1cn;

// SmallInteger OOPs (computed via GCI_I32_TO_OOP macro)
export const OOP_Zero = 0x02n;
export const OOP_One = 0x0an;
export const OOP_Two = 0x12n;
export const OOP_Three = 0x1an;
export const OOP_Four = 0x22n;

// Perform flags (from gcicmn.ht)
export const GCI_PERFORM_FLAG_ENABLE_DEBUG = 1;
// Place a single-step breakpoint at the start of the executed code and run to
// it, so execution halts on the first statement (Pharo-style "Debug It").
// Implies GCI_PERFORM_FLAG_INTERPRETED (native code off, required for stepping).
export const GCI_PERFORM_FLAG_SINGLE_STEP = 4;
// Run the execution interpreted (native code off). GemStone cannot single-step
// native code (error 6014) and a process must START interpreted to be
// steppable, so every execution that may end up in the debugger passes this.
// No effect where native code is unavailable anyway (e.g. Darwin/ARM builds).
export const GCI_PERFORM_FLAG_INTERPRETED = 0x20;

// Login flags (from gci.ht)
// Tells GciTsLogin the `gemstonePassword` argument is already ciphertext, as produced by
// GciTsEncrypt, rather than plaintext.
export const GCI_LOGIN_PW_ENCRYPTED = 0x1;

// Suppresses libgcits' unsolicited ` gcits login:` / ` gcits logout:` printf()s
// to stdout, which are the majority of the test suite's output and bypass the
// JS console entirely. Present with this value since 3.6.2, so no version
// gating is needed.
export const GCI_LOGIN_QUIET = 0x10;

// GCI error codes (from gcierr.ht)
// The session pointer passed to a GCI call doesn't identify a live session --
// e.g. it was already logged out (and freed) or never valid to begin with.
export const GCI_ERR_BAD_SESSION_ID = 4100;
// A GCI call was made before a previous non-blocking call on the session
// completed. A logout while a blocking call runs on another thread answers
// it too, and leaves the session usable (verified on 3.6.2, 3.6.8, 3.7.2,
// 3.7.4.3 and 3.7.5).
export const GCI_ERR_OP_IN_PROGRESS = 2203;
// The Data Curator is shutting this session down (gcierr.ht). A logout of a gem
// the stone already stopped answers it.
export const GS_ERR_SESSION_SHUTDOWN = 4059;
// The connection to the gem failed: "socket read EOF" once its process has died.
export const NET_ERROR = 4137;
// A Halt was signalled, e.g. by `self pause`.
export const GS_ERR_HALT = 2709;
// A soft break was received, e.g. from the user's Cancel.
export const SOFT_BREAK_ERROR = 6003;
// A ClientForwarder send (#clientForwarderSend), as a Transcript write under clientForwarder mode.
export const CLIENT_FORWARDER_SEND_ERR = 2336;

// Class OOPs (from gcioop.ht)
export const OOP_CLASS_STRING = 74753n;
export const OOP_CLASS_UTF8 = 154113n;
export const OOP_CLASS_BOOLEAN = 68097n;
export const OOP_CLASS_CHARACTER = 68353n;
export const OOP_CLASS_SMALL_INTEGER = 74241n;
export const OOP_CLASS_UNDEFINED_OBJECT = 76289n;
export const OOP_CLASS_SMALL_DOUBLE = 121345n;

/**
 * Whether `oop` names an object in the repository, which can be in the export
 * set: not an immediate (SmallInteger, Character, nil, …), and not OOP_ILLEGAL,
 * which carries the same tag. Read off the tag bits, with no GCI call.
 */
export function isObjectOop(oop: bigint): boolean {
  return (oop & 0x7n) === BigInt(OOP_TAG_POM_OOP) && oop !== OOP_ILLEGAL;
}

/**
 * koffi answers a uint64 as a Number when it fits in `Number.MAX_SAFE_INTEGER`
 * and as a BigInt otherwise; normalise to BigInt so it compares with the OOP
 * constants above.
 */
export function toBigInt(value: number | bigint): bigint {
  return typeof value === 'bigint' ? value : BigInt(value);
}
