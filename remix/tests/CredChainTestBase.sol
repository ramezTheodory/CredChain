// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// Shared setup and helpers for the two CredChain test files (not a test file itself).
import "../contracts/CredChain.sol";
import {IAccessControl} from "@openzeppelin/contracts@5.6.1/access/IAccessControl.sol";
import {IERC721Errors} from "@openzeppelin/contracts@5.6.1/interfaces/draft-IERC6093.sol";

/// @dev Stand-in for a wallet. Calls go out with msg.sender = this Actor, so one test
///      contract can play admin, issuers, students and an outsider. Returns the revert
///      data instead of reverting, so tests can check which custom error was thrown.
contract Actor {
    function exec(address target, bytes memory data) public returns (bool ok, bytes memory ret) {
        (ok, ret) = target.call(data);
    }
}

abstract contract CredChainTestBase {

    CredChain c;
    Actor admin;
    Actor issuer;
    Actor issuer2;
    Actor student;
    Actor student2;
    Actor outsider;

    // ------------------------------------------------------------------
    // Helpers
    // ------------------------------------------------------------------

    function h(string memory s) internal pure returns (bytes32) {
        return keccak256(bytes(s));
    }

    function selectorOf(bytes memory ret) internal pure returns (bytes4 sel) {
        if (ret.length < 4) return bytes4(0);
        assembly {
            sel := mload(add(ret, 32))
        }
    }

    /// Runs a call as `who` and returns true if it reverted with the expected custom error.
    function reverts(Actor who, bytes memory data, bytes4 expected) internal returns (bool) {
        (bool ok, bytes memory ret) = who.exec(address(c), data);
        return !ok && selectorOf(ret) == expected;
    }

    function succeeds(Actor who, bytes memory data) internal returns (bool ok) {
        (ok, ) = who.exec(address(c), data);
    }

    function issueAs(Actor who, address to, string memory doc) internal returns (bool) {
        return succeeds(who, abi.encodeCall(CredChain.issue, (to, h(doc), 0, "")));
    }

    function status(string memory doc) internal view returns (uint256) {
        (CredChain.Status s, , , , ) = c.verify(h(doc));
        return uint256(s);
    }

    // Status values: 0 NotFound, 1 Valid, 2 Revoked, 3 Expired

    // ------------------------------------------------------------------
    // Fresh contract before every test: admin + one accredited issuer
    // ------------------------------------------------------------------

    function beforeEach() public virtual {
        admin = new Actor();
        issuer = new Actor();
        issuer2 = new Actor();
        student = new Actor();
        student2 = new Actor();
        outsider = new Actor();
        c = new CredChain(address(admin));
        require(succeeds(admin, abi.encodeCall(CredChain.addIssuer, (address(issuer), "Faculty of Engineering"))), "setup");
    }

}
