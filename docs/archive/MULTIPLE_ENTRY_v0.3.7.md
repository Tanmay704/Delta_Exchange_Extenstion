# Delta Scalper v0.3.7 — multiple entries

Multiple entries are permitted while a position or other entry order exists. Before submitting, the floating panel refreshes the current position and asks for confirmation. Same-direction entries warn that they add exposure and change the aggregate average entry price/size. Opposite-direction entries warn that they can reduce, close, or reverse the position according to Delta's position mode and order size.

After a fill, protection is recalculated from the authoritative aggregate position snapshot. If protection cannot be verified, the extension reports a critical error and does not automatically close the entire aggregate position, which could unintentionally close exposure from earlier entries.

The extension serializes its own in-flight market submissions to prevent rapid duplicate clicks. This is not a guarantee of independent per-entry positions; Delta may net orders into one position for the product.
