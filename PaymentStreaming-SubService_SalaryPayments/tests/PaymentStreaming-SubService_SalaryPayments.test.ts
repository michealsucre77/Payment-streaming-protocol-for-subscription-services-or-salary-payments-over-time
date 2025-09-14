import { describe, it, expect, beforeEach } from 'vitest';

// Mock Clarinet contract interaction
const mockContract = {
  deposits: new Map(),
  streams: new Map(),
  streamBalances: new Map(),
  nextStreamId: 1,
  protocolFeeRate: 100, // 1%

  // Simulate contract functions
  deposit(user, amount) {
    const currentBalance = this.deposits.get(user) || 0;
    const newBalance = currentBalance + amount;
    this.deposits.set(user, newBalance);
    return { success: true, balance: newBalance };
  },

  getUserBalance(user) {
    return this.deposits.get(user) || 0;
  },

  createStream(sender, recipient, totalAmount, ratePerSecond, startTime, duration) {
    const senderBalance = this.getUserBalance(sender);
    if (senderBalance < totalAmount) {
      return { success: false, error: 'insufficient-balance' };
    }

    const streamId = this.nextStreamId++;
    const endTime = startTime + duration;
    
    // Deduct from sender balance
    this.deposits.set(sender, senderBalance - totalAmount);
    
    // Create stream
    this.streams.set(streamId, {
      sender,
      recipient,
      tokenAmount: totalAmount,
      ratePerSecond,
      startTime,
      endTime,
      lastClaimTime: startTime,
      totalClaimed: 0,
      isActive: true
    });

    this.streamBalances.set(streamId, {
      deposited: totalAmount,
      remaining: totalAmount
    });

    return { success: true, streamId };
  },

  calculateClaimableAmount(streamId, currentTime) {
    const stream = this.streams.get(streamId);
    const balance = this.streamBalances.get(streamId);
    
    if (!stream || !stream.isActive) return 0;
    if (currentTime < stream.startTime) return 0;

    const effectiveCurrentTime = currentTime > stream.endTime ? stream.endTime : currentTime;
    const latestTime = stream.startTime > stream.lastClaimTime ? stream.startTime : stream.lastClaimTime;
    const timeElapsed = effectiveCurrentTime - latestTime;
    const claimable = stream.ratePerSecond * timeElapsed;
    
    return claimable < balance.remaining ? claimable : balance.remaining;
  },

  claimStream(recipient, streamId, currentTime) {
    const stream = this.streams.get(streamId);
    if (!stream || stream.recipient !== recipient || !stream.isActive) {
      return { success: false, error: 'unauthorized-or-inactive' };
    }

    const claimableAmount = this.calculateClaimableAmount(streamId, currentTime);
    if (claimableAmount === 0) {
      return { success: false, error: 'nothing-to-claim' };
    }

    const protocolFee = Math.floor((claimableAmount * this.protocolFeeRate) / 10000);
    const netAmount = claimableAmount - protocolFee;

    // Update stream
    stream.lastClaimTime = currentTime;
    stream.totalClaimed += claimableAmount;

    // Update balance
    const balance = this.streamBalances.get(streamId);
    balance.remaining -= claimableAmount;

    return { 
      success: true, 
      claimed: claimableAmount, 
      netReceived: netAmount, 
      fee: protocolFee 
    };
  },

  getStream(streamId) {
    return this.streams.get(streamId);
  }
};

describe('Payment Streaming Contract', () => {
  beforeEach(() => {
    // Reset contract state
    mockContract.deposits.clear();
    mockContract.streams.clear();
    mockContract.streamBalances.clear();
    mockContract.nextStreamId = 1;
  });

  describe('Deposit and Balance Management', () => {
    it('should allow users to deposit tokens', () => {
      const user = 'SP1TESTUSER';
      const amount = 1000000; // 1 STX in micro-STX
      
      const result = mockContract.deposit(user, amount);
      
      expect(result.success).toBe(true);
      expect(result.balance).toBe(amount);
      expect(mockContract.getUserBalance(user)).toBe(amount);
    });

    it('should accumulate multiple deposits', () => {
      const user = 'SP1TESTUSER';
      
      mockContract.deposit(user, 500000);
      mockContract.deposit(user, 300000);
      
      expect(mockContract.getUserBalance(user)).toBe(800000);
    });
  });

  describe('Stream Creation', () => {
    it('should create a payment stream successfully', () => {
      const sender = 'SP1SENDER';
      const recipient = 'SP1RECIPIENT';
      const totalAmount = 864000; // 0.864 STX
      const ratePerSecond = 10; // 10 micro-STX per second
      const startTime = 1694025600;
      const duration = 86400; // 1 day

      // Sender deposits funds first
      mockContract.deposit(sender, 1000000);
      
      const result = mockContract.createStream(
        sender, recipient, totalAmount, ratePerSecond, startTime, duration
      );
      
      expect(result.success).toBe(true);
      expect(result.streamId).toBe(1);
      expect(mockContract.getUserBalance(sender)).toBe(1000000 - totalAmount);
      
      const stream = mockContract.getStream(1);
      expect(stream.sender).toBe(sender);
      expect(stream.recipient).toBe(recipient);
      expect(stream.ratePerSecond).toBe(ratePerSecond);
      expect(stream.isActive).toBe(true);
    });

    it('should fail when sender has insufficient balance', () => {
      const sender = 'SP1SENDER';
      const recipient = 'SP1RECIPIENT';
      
      mockContract.deposit(sender, 100000); // Only 0.1 STX
      
      const result = mockContract.createStream(
        sender, recipient, 500000, 10, 1694025600, 86400
      );
      
      expect(result.success).toBe(false);
      expect(result.error).toBe('insufficient-balance');
    });
  });

  describe('Stream Claims', () => {
    it('should calculate correct claimable amount', () => {
      const sender = 'SP1SENDER';
      const recipient = 'SP1RECIPIENT';
      const ratePerSecond = 10;
      const startTime = 1694025600;
      
      mockContract.deposit(sender, 1000000);
      const { streamId } = mockContract.createStream(
        sender, recipient, 864000, ratePerSecond, startTime, 86400
      );
      
      // After 1 hour (3600 seconds)
      const currentTime = startTime + 3600;
      const claimable = mockContract.calculateClaimableAmount(streamId, currentTime);
      
      expect(claimable).toBe(ratePerSecond * 3600); // 36000 micro-STX
    });

    it('should allow recipient to claim streamed tokens', () => {
      const sender = 'SP1SENDER';
      const recipient = 'SP1RECIPIENT';
      const ratePerSecond = 10;
      const startTime = 1694025600;
      
      mockContract.deposit(sender, 1000000);
      const { streamId } = mockContract.createStream(
        sender, recipient, 864000, ratePerSecond, startTime, 86400
      );
      
      // Claim after 1 hour
      const claimTime = startTime + 3600;
      const result = mockContract.claimStream(recipient, streamId, claimTime);
      
      expect(result.success).toBe(true);
      expect(result.claimed).toBe(36000);
      expect(result.netReceived).toBe(35640); // After 1% fee
      expect(result.fee).toBe(360);
      
      // Verify stream state updated
      const stream = mockContract.getStream(streamId);
      expect(stream.lastClaimTime).toBe(claimTime);
      expect(stream.totalClaimed).toBe(36000);
    });

    it('should prevent unauthorized claims', () => {
      const sender = 'SP1SENDER';
      const recipient = 'SP1RECIPIENT';
      const unauthorized = 'SP1HACKER';
      
      mockContract.deposit(sender, 1000000);
      const { streamId } = mockContract.createStream(
        sender, recipient, 864000, 10, 1694025600, 86400
      );
      
      const result = mockContract.claimStream(unauthorized, streamId, 1694025600 + 3600);
      
      expect(result.success).toBe(false);
      expect(result.error).toBe('unauthorized-or-inactive');
    });

    it('should not allow claims before stream starts', () => {
      const sender = 'SP1SENDER';
      const recipient = 'SP1RECIPIENT';
      const startTime = 1694025600;
      
      mockContract.deposit(sender, 1000000);
      const { streamId } = mockContract.createStream(
        sender, recipient, 864000, 10, startTime, 86400
      );
      
      // Try to claim before start time
      const claimable = mockContract.calculateClaimableAmount(streamId, startTime - 1000);
      expect(claimable).toBe(0);
    });
  });

  describe('Stream Progression', () => {
    it('should handle multiple claims correctly', () => {
      const sender = 'SP1SENDER';
      const recipient = 'SP1RECIPIENT';
      const ratePerSecond = 10;
      const startTime = 1694025600;
      
      mockContract.deposit(sender, 1000000);
      const { streamId } = mockContract.createStream(
        sender, recipient, 864000, ratePerSecond, startTime, 86400
      );
      
      // First claim after 1 hour
      let result1 = mockContract.claimStream(recipient, streamId, startTime + 3600);
      expect(result1.claimed).toBe(36000);
      
      // Second claim after another hour
      let result2 = mockContract.claimStream(recipient, streamId, startTime + 7200);
      expect(result2.claimed).toBe(36000); // Same amount for next hour
      
      // Total claimed should be cumulative
      const stream = mockContract.getStream(streamId);
      expect(stream.totalClaimed).toBe(72000);
    });

    it('should respect stream end time', () => {
      const sender = 'SP1SENDER';
      const recipient = 'SP1RECIPIENT';
      const ratePerSecond = 10;
      const startTime = 1694025600;
      const duration = 3600; // 1 hour stream
      
      mockContract.deposit(sender, 1000000);
      const { streamId } = mockContract.createStream(
        sender, recipient, 86400, ratePerSecond, startTime, duration
      );
      
      // Try to claim way after stream ends
      const claimTime = startTime + 7200; // 2 hours after start
      const claimable = mockContract.calculateClaimableAmount(streamId, claimTime);
      
      // Should only be claimable for the 1-hour duration
      expect(claimable).toBe(ratePerSecond * duration); // 36000
    });
  });
});