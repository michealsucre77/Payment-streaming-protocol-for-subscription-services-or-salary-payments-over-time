;; Payment Streaming Protocol
;; A smart contract for continuous payment streams for subscriptions or salaries

;; Constants
(define-constant contract-owner tx-sender)
(define-constant err-owner-only (err u100))
(define-constant err-not-found (err u101))
(define-constant err-insufficient-balance (err u102))
(define-constant err-stream-not-active (err u103))
(define-constant err-unauthorized (err u104))
(define-constant err-invalid-params (err u105))
(define-constant err-stream-exists (err u106))
(define-constant err-nothing-to-claim (err u107))

;; Data Variables
(define-data-var next-stream-id uint u1)
(define-data-var protocol-fee-rate uint u100) ;; 1% = 100 basis points

;; Data Maps
(define-map streams
    { stream-id: uint }
    {
        sender: principal,
        recipient: principal,
        token-amount: uint,
        rate-per-second: uint,
        start-time: uint,
        end-time: uint,
        last-claim-time: uint,
        total-claimed: uint,
        is-active: bool
    }
)

(define-map user-deposits
    { user: principal }
    { balance: uint }
)

(define-map stream-balances
    { stream-id: uint }
    { deposited: uint, remaining: uint }
)

;; Read-only functions
(define-read-only (get-stream (stream-id uint))
    (map-get? streams { stream-id: stream-id })
)

(define-read-only (get-user-balance (user principal))
    (default-to u0 (get balance (map-get? user-deposits { user: user })))
)

(define-read-only (get-stream-balance (stream-id uint))
    (map-get? stream-balances { stream-id: stream-id })
)

(define-read-only (calculate-claimable-amount (stream-id uint) (current-time uint))
    (let (
        (stream (unwrap! (get-stream stream-id) (err err-not-found)))
        (start-time (get start-time stream))
        (end-time (get end-time stream))
        (last-claim (get last-claim-time stream))
        (rate (get rate-per-second stream))
        (total-claimed (get total-claimed stream))
        (is-active (get is-active stream))
    )
        (if (and is-active (>= current-time start-time))
            (let (
                (effective-current-time (if (> current-time end-time) end-time current-time))
                (latest-time (if (> start-time last-claim) start-time last-claim))
                (time-elapsed (- effective-current-time latest-time))
                (claimable (* rate time-elapsed))
                (stream-balance-info (unwrap! (get-stream-balance stream-id) (err err-not-found)))
                (remaining-balance (get remaining stream-balance-info))
                (final-claimable (if (< claimable remaining-balance) claimable remaining-balance))
            )
                (ok final-claimable)
            )
            (ok u0)
        )
    )
)

(define-read-only (get-protocol-fee-rate)
    (var-get protocol-fee-rate)
)

(define-read-only (get-next-stream-id)
    (var-get next-stream-id)
)

;; Private functions
(define-private (transfer-tokens (from principal) (to principal) (amount uint))
    (stx-transfer? amount from to)
)

(define-private (calculate-protocol-fee (amount uint))
    (/ (* amount (var-get protocol-fee-rate)) u10000)
)

;; Public functions

;; Deposit funds to user balance
(define-public (deposit (amount uint))
    (let (
        (current-balance (get-user-balance tx-sender))
        (new-balance (+ current-balance amount))
    )
        (try! (stx-transfer? amount tx-sender (as-contract tx-sender)))
        (map-set user-deposits 
            { user: tx-sender } 
            { balance: new-balance }
        )
        (ok new-balance)
    )
)

;; Withdraw funds from user balance
(define-public (withdraw (amount uint))
    (let (
        (current-balance (get-user-balance tx-sender))
    )
        (asserts! (>= current-balance amount) err-insufficient-balance)
        (try! (as-contract (stx-transfer? amount tx-sender tx-sender)))
        (map-set user-deposits 
            { user: tx-sender } 
            { balance: (- current-balance amount) }
        )
        (ok (- current-balance amount))
    )
)

;; Create a new payment stream
(define-public (create-stream 
    (recipient principal) 
    (total-amount uint) 
    (rate-per-second uint) 
    (start-time uint) 
    (duration-seconds uint))
    (let (
        (stream-id (var-get next-stream-id))
        (end-time (+ start-time duration-seconds))
        (sender-balance (get-user-balance tx-sender))
    )
        (asserts! (> total-amount u0) err-invalid-params)
        (asserts! (> rate-per-second u0) err-invalid-params)
        (asserts! (> duration-seconds u0) err-invalid-params)
        (asserts! (>= sender-balance total-amount) err-insufficient-balance)
        
        ;; Deduct from sender's balance
        (map-set user-deposits 
            { user: tx-sender } 
            { balance: (- sender-balance total-amount) }
        )
        
        ;; Create stream
        (map-set streams 
            { stream-id: stream-id }
            {
                sender: tx-sender,
                recipient: recipient,
                token-amount: total-amount,
                rate-per-second: rate-per-second,
                start-time: start-time,
                end-time: end-time,
                last-claim-time: start-time,
                total-claimed: u0,
                is-active: true
            }
        )
        
        ;; Set stream balance
        (map-set stream-balances 
            { stream-id: stream-id }
            { deposited: total-amount, remaining: total-amount }
        )
        
        ;; Increment stream ID
        (var-set next-stream-id (+ stream-id u1))
        (ok stream-id)
    )
)

;; Claim available tokens from a stream
(define-public (claim-stream (stream-id uint) (current-time uint))
    (let (
        (stream (unwrap! (get-stream stream-id) err-not-found))
        (recipient (get recipient stream))
        (claimable-result (unwrap! (calculate-claimable-amount stream-id current-time) err-not-found))
        (stream-balance-info (unwrap! (get-stream-balance stream-id) err-not-found))
        (protocol-fee (calculate-protocol-fee claimable-result))
        (net-amount (- claimable-result protocol-fee))
    )
        (asserts! (is-eq tx-sender recipient) err-unauthorized)
        (asserts! (get is-active stream) err-stream-not-active)
        (asserts! (> claimable-result u0) err-nothing-to-claim)
        
        ;; Transfer tokens to recipient (minus protocol fee)
        (try! (as-contract (stx-transfer? net-amount tx-sender recipient)))
        
        ;; Transfer protocol fee to contract owner
        (try! (as-contract (stx-transfer? protocol-fee tx-sender contract-owner)))
        
        ;; Update stream
        (map-set streams 
            { stream-id: stream-id }
            (merge stream {
                last-claim-time: current-time,
                total-claimed: (+ (get total-claimed stream) claimable-result)
            })
        )
        
        ;; Update stream balance
        (map-set stream-balances 
            { stream-id: stream-id }
            (merge stream-balance-info {
                remaining: (- (get remaining stream-balance-info) claimable-result)
            })
        )
        
        (ok { claimed: claimable-result, net-received: net-amount, fee: protocol-fee })
    )
)

;; Cancel a stream (only sender can cancel)
(define-public (cancel-stream (stream-id uint) (current-time uint))
    (let (
        (stream (unwrap! (get-stream stream-id) err-not-found))
        (sender (get sender stream))
        (recipient (get recipient stream))
        (stream-balance-info (unwrap! (get-stream-balance stream-id) err-not-found))
        (remaining-balance (get remaining stream-balance-info))
        (claimable-result (unwrap! (calculate-claimable-amount stream-id current-time) err-not-found))
        (refund-amount (- remaining-balance claimable-result))
        (protocol-fee (calculate-protocol-fee claimable-result))
        (net-claimable (- claimable-result protocol-fee))
    )
        (asserts! (is-eq tx-sender sender) err-unauthorized)
        (asserts! (get is-active stream) err-stream-not-active)
        
        ;; If there's claimable amount, send to recipient
        (if (> claimable-result u0)
            (begin
                (try! (as-contract (stx-transfer? net-claimable tx-sender recipient)))
                (try! (as-contract (stx-transfer? protocol-fee tx-sender contract-owner)))
            )
            true
        )
        
        ;; Refund remaining balance to sender
        (if (> refund-amount u0)
            (let (
                (sender-balance (get-user-balance sender))
            )
                (map-set user-deposits 
                    { user: sender } 
                    { balance: (+ sender-balance refund-amount) }
                )
            )
            true
        )
        
        ;; Deactivate stream
        (map-set streams 
            { stream-id: stream-id }
            (merge stream {
                is-active: false,
                last-claim-time: current-time,
                total-claimed: (+ (get total-claimed stream) claimable-result)
            })
        )
        
        ;; Update stream balance
        (map-set stream-balances 
            { stream-id: stream-id }
            (merge stream-balance-info { remaining: u0 })
        )
        
        (ok { 
            refunded: refund-amount, 
            final-payment: net-claimable, 
            fee: protocol-fee 
        })
    )
)

;; Update protocol fee rate (owner only)
(define-public (set-protocol-fee-rate (new-rate uint))
    (begin
        (asserts! (is-eq tx-sender contract-owner) err-owner-only)
        (asserts! (<= new-rate u1000) err-invalid-params) ;; Max 10%
        (var-set protocol-fee-rate new-rate)
        (ok new-rate)
    )
)

;; Emergency pause stream (owner only)
(define-public (emergency-pause-stream (stream-id uint))
    (let (
        (stream (unwrap! (get-stream stream-id) err-not-found))
    )
        (asserts! (is-eq tx-sender contract-owner) err-owner-only)
        (map-set streams 
            { stream-id: stream-id }
            (merge stream { is-active: false })
        )
        (ok true)
    )
)