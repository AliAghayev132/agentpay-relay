// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title AgentPayReceipts
/// @notice On-chain ledger for agent-to-agent payments settled through HSP on
///         HSK Chain. The relay records one receipt per HSP flow once the
///         gateway reports the payment as safe/finalized, and enforces a
///         per-agent daily spending cap so a misbehaving agent is stopped by
///         the chain itself, not only by off-chain policy.
contract AgentPayReceipts {
    struct Receipt {
        address payer;
        address payee;
        uint256 amountRaw; // token_total_raw, in the token's raw units
        bytes32 settlementTx; // HSP payment.tx_signature
        uint64 recordedAt;
        string merchantName; // HSP merchant_name used for attribution
    }

    address public owner;
    mapping(address => bool) public recorders;

    /// payer => daily cap in raw token units (0 = no cap)
    mapping(address => uint256) public dailyCap;
    /// payer => day index => spent raw units
    mapping(address => mapping(uint256 => uint256)) public spentPerDay;

    /// keccak256(flow_id) => receipt
    mapping(bytes32 => Receipt) private receipts;
    bytes32[] public flowKeys;

    event RecorderSet(address indexed recorder, bool allowed);
    event DailyCapSet(address indexed payer, uint256 capRaw);
    event ReceiptRecorded(
        bytes32 indexed flowKey,
        address indexed payer,
        address indexed payee,
        uint256 amountRaw,
        bytes32 settlementTx,
        string merchantName
    );

    error NotOwner();
    error NotRecorder();
    error AlreadyRecorded(bytes32 flowKey);
    error DailyCapExceeded(address payer, uint256 attempted, uint256 cap);
    error InvalidReceipt();

    constructor() {
        owner = msg.sender;
        recorders[msg.sender] = true;
        emit RecorderSet(msg.sender, true);
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    function setRecorder(address recorder, bool allowed) external onlyOwner {
        recorders[recorder] = allowed;
        emit RecorderSet(recorder, allowed);
    }

    function setDailyCap(address payer, uint256 capRaw) external onlyOwner {
        dailyCap[payer] = capRaw;
        emit DailyCapSet(payer, capRaw);
    }

    function today() public view returns (uint256) {
        return block.timestamp / 1 days;
    }

    /// @notice Remaining spend for `payer` today, or type(uint256).max when uncapped.
    function remainingToday(address payer) external view returns (uint256) {
        uint256 cap = dailyCap[payer];
        if (cap == 0) return type(uint256).max;
        uint256 spent = spentPerDay[payer][today()];
        return spent >= cap ? 0 : cap - spent;
    }

    function recordReceipt(
        string calldata flowId,
        address payer,
        address payee,
        uint256 amountRaw,
        bytes32 settlementTx,
        string calldata merchantName
    ) external returns (bytes32 flowKey) {
        if (!recorders[msg.sender]) revert NotRecorder();
        if (payer == address(0) || payee == address(0) || amountRaw == 0 || bytes(flowId).length == 0) {
            revert InvalidReceipt();
        }
        flowKey = keccak256(bytes(flowId));
        if (receipts[flowKey].recordedAt != 0) revert AlreadyRecorded(flowKey);

        uint256 cap = dailyCap[payer];
        uint256 day = today();
        uint256 next = spentPerDay[payer][day] + amountRaw;
        if (cap != 0 && next > cap) revert DailyCapExceeded(payer, next, cap);
        spentPerDay[payer][day] = next;

        receipts[flowKey] = Receipt(payer, payee, amountRaw, settlementTx, uint64(block.timestamp), merchantName);
        flowKeys.push(flowKey);
        emit ReceiptRecorded(flowKey, payer, payee, amountRaw, settlementTx, merchantName);
    }

    function getReceipt(string calldata flowId) external view returns (Receipt memory) {
        return receipts[keccak256(bytes(flowId))];
    }

    function receiptCount() external view returns (uint256) {
        return flowKeys.length;
    }
}
