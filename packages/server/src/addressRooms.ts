/**
 * Live-count of rooms per address, enforcing the per-address room cap. A room calls
 * {@link AddressRoomTracker.tryEnter} once (at create) and {@link AddressRoomTracker.leave} once
 * (at dispose), so the count answers how many rooms an address currently owns.
 */
export class AddressRoomTracker {
  private counts = new Map<string, number>();

  /** Maximum rooms one address may own at once; larger values are ineffective. */
  constructor(private readonly maxRooms: number) {}

  /**
   * Records a room for `address` and returns true; returns false and records nothing when the
   * address is already at the cap.
   */
  tryEnter(address: string): boolean {
    const count = this.counts.get(address) ?? 0;
    if (count >= this.maxRooms) return false;
    this.counts.set(address, count + 1);
    return true;
  }

  /** Releases one room for `address` (a room disposed after a refused enter is tolerated). */
  leave(address: string): void {
    const count = (this.counts.get(address) ?? 0) - 1;
    if (count <= 0) this.counts.delete(address);
    else this.counts.set(address, count);
  }

  /** Live room count for `address` (0 when the address is unknown). */
  count(address: string): number {
    return this.counts.get(address) ?? 0;
  }
}
