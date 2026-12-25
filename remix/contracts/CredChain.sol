// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC721} from "@openzeppelin/contracts@5.6.1/token/ERC721/ERC721.sol";
import {AccessControl} from "@openzeppelin/contracts@5.6.1/access/AccessControl.sol";
import {Pausable} from "@openzeppelin/contracts@5.6.1/utils/Pausable.sol";

/// @title CredChain - soulbound academic credentials
/// @notice Each credential is a non-transferable ERC-721 token that stores only the
///         keccak256 hash of the certificate PDF. Accredited issuers mint, the admin
///         accredits and suspends issuers, and anyone can verify a document hash.
contract CredChain is ERC721, AccessControl, Pausable {
    // ------------------------------------------------------------------
    // Roles, types and constants
    // ------------------------------------------------------------------

    /// @notice Role held by accredited issuers (faculties, training centres).
    bytes32 public constant ISSUER_ROLE = keccak256("ISSUER_ROLE");

    /// @notice Maximum credentials per batchIssue call (bounds gas, prevents block-gas DoS).
    uint256 public constant MAX_BATCH = 50;

    /// @notice Verification result. NotFound is first so the default value 0 means "not found".
    enum Status {
        NotFound,
        Valid,
        Revoked,
        Expired
    }

    /// @notice On-chain record of one credential. Field order packs into 3 storage slots:
    ///         slot 0: docHash (32 B) | slot 1: issuer (20 B) + issuedAt (8 B) | slot 2: expiresAt (8 B) + revoked (1 B)
    struct Credential {
        bytes32 docHash;
        address issuer;
        uint64 issuedAt;
        uint64 expiresAt; // 0 = never expires
        bool revoked;
    }

    // ------------------------------------------------------------------
    // Storage
    // ------------------------------------------------------------------

    uint256 private _nextId = 1; // token ids start at 1 so 0 can mean "none"
    mapping(uint256 => Credential) private _creds;
    /// @notice Document hash => token id (0 if never issued).
    mapping(bytes32 => uint256) public hashToToken;
    mapping(address => uint256[]) private _studentTokens;
    mapping(uint256 => string) private _uris;
    /// @notice Display name of each issuer, set by the admin.
    mapping(address => string) public issuerName;

    // ------------------------------------------------------------------
    // Errors and events
    // ------------------------------------------------------------------

    error Soulbound();
    error ZeroAddress();
    error ZeroHash();
    error DuplicateHash(bytes32 docHash);
    error NotIssuerOf(uint256 tokenId);
    error AlreadyRevoked(uint256 tokenId);
    error LengthMismatch();
    error InvalidExpiry();
    error InvalidReason();
    error BatchTooLarge(uint256 size);

    event IssuerAdded(address indexed issuer, string name);
    event IssuerSuspended(address indexed issuer);
    event CredentialIssued(uint256 indexed tokenId, address indexed student, address indexed issuer, bytes32 docHash);
    event CredentialRevoked(uint256 indexed tokenId, uint8 reason);

    // ------------------------------------------------------------------
    // Constructor
    // ------------------------------------------------------------------

    /// @param admin Address that receives DEFAULT_ADMIN_ROLE (the university registrar).
    constructor(address admin) ERC721("CredChain Credential", "CRED") {
        if (admin == address(0)) revert ZeroAddress();
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
    }

    // ------------------------------------------------------------------
    // Admin
    // ------------------------------------------------------------------

    /// @notice Accredit an issuer and store its display name.
    /// @param issuer Issuer wallet address.
    /// @param name Human-readable issuer name, e.g. "Faculty of Engineering".
    function addIssuer(address issuer, string calldata name) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (issuer == address(0)) revert ZeroAddress();
        issuerName[issuer] = name;
        _grantRole(ISSUER_ROLE, issuer);
        emit IssuerAdded(issuer, name);
    }

    /// @notice Remove an issuer's right to issue. Past credentials stay valid unless revoked.
    /// @param issuer Issuer wallet address.
    function suspendIssuer(address issuer) external onlyRole(DEFAULT_ADMIN_ROLE) {
        _revokeRole(ISSUER_ROLE, issuer);
        emit IssuerSuspended(issuer);
    }

    /// @notice Emergency stop: blocks issue and batchIssue, and revoke by issuers (the admin can still revoke).
    function pause() external onlyRole(DEFAULT_ADMIN_ROLE) {
        _pause();
    }

    /// @notice Lift the emergency stop.
    function unpause() external onlyRole(DEFAULT_ADMIN_ROLE) {
        _unpause();
    }

    // ------------------------------------------------------------------
    // Issuing
    // ------------------------------------------------------------------

    /// @notice Issue one soulbound credential to a student.
    /// @param student Recipient wallet.
    /// @param docHash keccak256 of the certificate PDF bytes.
    /// @param expiresAt Unix timestamp after which the credential is Expired (0 = never).
    /// @param uri Optional token URI (e.g. ipfs://CID), empty string for none.
    /// @return tokenId The new token id.
    function issue(address student, bytes32 docHash, uint64 expiresAt, string calldata uri)
        external
        onlyRole(ISSUER_ROLE)
        whenNotPaused
        returns (uint256)
    {
        return _issueOne(student, docHash, expiresAt, uri);
    }

    /// @notice Issue up to MAX_BATCH credentials in one transaction, all with the same expiry.
    /// @param students Recipient wallets.
    /// @param hashes Document hashes, same order and length as students.
    /// @param expiresAt Shared expiry timestamp (0 = never).
    function batchIssue(address[] calldata students, bytes32[] calldata hashes, uint64 expiresAt)
        external
        onlyRole(ISSUER_ROLE)
        whenNotPaused
    {
        if (students.length != hashes.length) revert LengthMismatch();
        if (students.length > MAX_BATCH) revert BatchTooLarge(students.length);
        for (uint256 i = 0; i < students.length; ++i) {
            _issueOne(students[i], hashes[i], expiresAt, "");
        }
    }

    /// @dev Shared body of issue and batchIssue: checks -> effects -> interaction (_mint) -> event.
    function _issueOne(address student, bytes32 docHash, uint64 expiresAt, string memory uri)
        internal
        returns (uint256 id)
    {
        // Checks
        if (student == address(0)) revert ZeroAddress();
        if (docHash == bytes32(0)) revert ZeroHash();
        if (hashToToken[docHash] != 0) revert DuplicateHash(docHash);
        if (expiresAt != 0 && expiresAt <= block.timestamp) revert InvalidExpiry();

        // Effects
        id = _nextId++;
        _creds[id] = Credential({
            docHash: docHash,
            issuer: msg.sender,
            issuedAt: uint64(block.timestamp),
            expiresAt: expiresAt,
            revoked: false
        });
        hashToToken[docHash] = id;
        _studentTokens[student].push(id);
        if (bytes(uri).length > 0) _uris[id] = uri;

        // Interaction: _mint, not _safeMint, so no onERC721Received callback into the recipient
        _mint(student, id);

        emit CredentialIssued(id, student, msg.sender, docHash);
    }

    // ------------------------------------------------------------------
    // Revocation
    // ------------------------------------------------------------------

    /// @notice Revoke a credential. Callable by the admin, or by the issuer that issued it
    ///         while that issuer is still accredited. While paused, only the admin can revoke.
    /// @param tokenId Credential token id.
    /// @param reason 1 = error, 2 = fraud, 3 = withdrawn.
    function revoke(uint256 tokenId, uint8 reason) external {
        _requireOwned(tokenId);
        Credential storage c = _creds[tokenId];
        bool isAdmin = hasRole(DEFAULT_ADMIN_ROLE, msg.sender);
        // A suspended issuer (stolen key) must not be able to revoke valid credentials.
        bool isActiveIssuer = msg.sender == c.issuer && hasRole(ISSUER_ROLE, msg.sender);
        if (!isAdmin && !isActiveIssuer) revert NotIssuerOf(tokenId);
        // During an emergency pause the admin can still clean up fraudulent credentials.
        if (!isAdmin) _requireNotPaused();
        if (c.revoked) revert AlreadyRevoked(tokenId);
        if (reason < 1 || reason > 3) revert InvalidReason();

        c.revoked = true; // flag only: the token is not burned, keeping an honest audit trail
        emit CredentialRevoked(tokenId, reason);
    }

    // ------------------------------------------------------------------
    // Views
    // ------------------------------------------------------------------

    /// @notice Verify a document hash. Needs no wallet.
    /// @param docHash keccak256 of the certificate PDF bytes.
    function verify(bytes32 docHash)
        external
        view
        returns (Status status, uint256 tokenId, address holder, address issuer, uint64 issuedAt)
    {
        tokenId = hashToToken[docHash];
        if (tokenId == 0) return (Status.NotFound, 0, address(0), address(0), 0);

        Credential storage c = _creds[tokenId];
        holder = ownerOf(tokenId);
        issuer = c.issuer;
        issuedAt = c.issuedAt;

        if (c.revoked) status = Status.Revoked;
        else if (c.expiresAt != 0 && block.timestamp > c.expiresAt) status = Status.Expired;
        else status = Status.Valid;
    }

    /// @notice All token ids ever issued to a student (including revoked ones).
    function credentialsOf(address student) external view returns (uint256[] memory) {
        return _studentTokens[student];
    }

    /// @notice Full on-chain record of one credential.
    function getCredential(uint256 tokenId) external view returns (Credential memory) {
        _requireOwned(tokenId);
        return _creds[tokenId];
    }

    // ------------------------------------------------------------------
    // Soulbound + required overrides
    // ------------------------------------------------------------------

    /// @dev In OpenZeppelin v5 every mint, transfer and burn goes through _update.
    ///      Allowing only from == address(0) (a mint) blocks transferFrom, safeTransferFrom and burn.
    function _update(address to, uint256 tokenId, address auth) internal override returns (address) {
        address from = _ownerOf(tokenId);
        if (from != address(0)) revert Soulbound();
        return super._update(to, tokenId, auth);
    }

    /// @notice Optional metadata URI stored at issue time (empty if none).
    function tokenURI(uint256 tokenId) public view override returns (string memory) {
        _requireOwned(tokenId);
        return _uris[tokenId];
    }

    /// @dev Both ERC721 and AccessControl implement ERC-165, so the override must name both.
    function supportsInterface(bytes4 interfaceId) public view override(ERC721, AccessControl) returns (bool) {
        return super.supportsInterface(interfaceId);
    }
}
