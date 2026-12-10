package local.tagent.android.core

// The floating ball's look ("Look" and "Status on the edge" in docs/design/android-floating-ball.md): the slate disc with a light ring inside its edge, the
// Wheel form's scroll wheel in the middle, and the ring in orange or red while the connection is not working. The sizes and the state mapping live here so
// they are tested on the JVM (BallLookTest); BallView draws them on the canvas as vectors (no bitmap: sharp on every density, and the ring takes the state's
// colour). No android.* import.

/** What the ring shows: nothing (the plain light ring: working, or nothing switched on), orange (trying) or red (needs the person). */
enum class BallEdge {
    NONE, ORANGE, RED;

    companion object {
        /** The worst state wins, as [BallStatus]: working and "nothing on" do not change the look (no green anywhere). */
        fun of(status: BallStatus?): BallEdge = of(status?.level)

        /** The ring of one level (the Status rows' drawings); null is nothing on. */
        fun of(level: StatusLevel?): BallEdge = when (level) {
            null, StatusLevel.WORKING -> NONE
            StatusLevel.TRYING -> ORANGE
            StatusLevel.NEEDS_YOU -> RED
        }
    }
}

/** A rounded rectangle centred on the ball, in dp: half its width and height, and its corner radius. */
data class Capsule(val halfWidth: Float, val halfHeight: Float, val corner: Float) {
    /** The same shape [scale] times larger. */
    fun scaled(scale: Float) = Capsule(halfWidth * scale, halfHeight * scale, corner * scale)

    /** How far its farthest point is from the ball's centre (a corner's arc). */
    val reach: Float get() = kotlin.math.hypot(halfWidth - corner, halfHeight - corner) + corner
}

/**
 * The ball's geometry and the user's two pictures (2026-12-10) made to read at the real size (32 dp, 88 px at 2.75x). All in dp, from the ball's centre.
 * The pictures' ring is 0.03 of the radius thick (half a dp here) at 0.94 of it; here it is 1.25 dp at 0.95, and 2 or 2.5 dp in a state's colour.
 */
object BallLook {
    /** The ball's radius (BallView.BALL_DP / 2). */
    const val RADIUS_DP = 16f

    /** The slate band between the disc's rim and the ring: the ring's outer edge is this far in, whatever its width. */
    const val BAND_DP = 0.75f

    /** The light ring's width while all is well; the orange and red rings are wider, inward, so a state does not rely on colour alone. */
    const val RING_DP = 1.25f
    const val ORANGE_RING_DP = 2f
    const val RED_RING_DP = 2.5f

    /** The move mode's primary ring: centred on the rim, so it covers the band and leaves the light ring visible. */
    const val MOVE_RING_DP = 2f

    /** The ring's outer radius. */
    val ringOuter: Float get() = RADIUS_DP - BAND_DP

    fun ringWidth(edge: BallEdge): Float = when (edge) {
        BallEdge.NONE -> RING_DP
        BallEdge.ORANGE -> ORANGE_RING_DP
        BallEdge.RED -> RED_RING_DP
    }

    /** The ring's inner radius for [edge]. */
    fun ringInner(edge: BallEdge): Float = ringOuter - ringWidth(edge)

    /** How far the ball's drawing reaches from its centre at [scale] (1, or BallView.MOVE_SCALE while it is moved): the move ring is the outermost part. */
    fun reach(scale: Float, moving: Boolean): Float = (if (moving) RADIUS_DP + MOVE_RING_DP / 2f else RADIUS_DP) * scale

    /**
     * The scroll wheel of the second picture, seen from the front, simplified for 32 dp: a dark outline around a tall ribbed wheel ([body], five ribs instead
     * of the picture's eleven), a light rim showing left and right of it ([rimIn]) and a small light axle tab on each side ([tabIn]); each light or slate
     * part sits in a dark outline shape ([tabOut], [rimOut], [bodyOut]) about 0.9 dp larger. [WHEEL_SCALE] makes it 0.95 times the picture's size so the
     * red ring clears it.
     */
    const val WHEEL_SCALE = 0.95f
    val tabOut = Capsule(7.4f, 4.6f, 1.8f).scaled(WHEEL_SCALE)
    val tabIn = Capsule(6.5f, 3.7f, 0.9f).scaled(WHEEL_SCALE)
    val rimOut = Capsule(5.8f, 10.7f, 3.6f).scaled(WHEEL_SCALE)
    val rimIn = Capsule(4.9f, 9.8f, 2.7f).scaled(WHEEL_SCALE)
    val bodyOut = Capsule(3.75f, 11.75f, 2.2f).scaled(WHEEL_SCALE)
    val body = Capsule(2.85f, 10.85f, 1.3f).scaled(WHEEL_SCALE)

    /** The ribs: [RIBS] round-capped bars [RIB_DP] thick and 2 x [RIB_HALF_DP] long, evenly from -[RIB_SPAN_DP] to +[RIB_SPAN_DP]. */
    const val RIBS = 5
    val RIB_DP = 1.1f * WHEEL_SCALE
    val RIB_HALF_DP = 1.85f * WHEEL_SCALE
    val RIB_SPAN_DP = 8.4f * WHEEL_SCALE

    /** The ribs' heights from the centre (y grows downward). */
    fun ribs(): List<Float> = (0 until RIBS).map { -RIB_SPAN_DP + 2f * RIB_SPAN_DP * it / (RIBS - 1) }

    /** The wheel's shapes from the back to the front: an outline shape, then the part inside it. */
    val wheelOutlines: List<Capsule> get() = listOf(tabOut, rimOut, bodyOut)
}
