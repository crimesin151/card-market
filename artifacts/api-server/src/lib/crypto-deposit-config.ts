export const TRC20_RECEIVE_ADDRESS = "TP9Dh8zX9XJHTQ7DjJvnXhPLy8gdYog2Gt";

export const cryptoDepositAddresses = [
  {
    asset: "BTC",
    network: "BITCOIN",
    networkLabel: "Bitcoin mainnet",
    address: "1METMieicXEbNLPnjtkz2aesHpAnQ4wmxp",
  },
  {
    asset: "USDT",
    network: "BEP20",
    networkLabel: "BNB Smart Chain · BEP-20",
    address: "0x2a5cdcbe09d7c206506a334e9f185bd9bcf59292",
  },
  {
    asset: "USDT",
    network: "TRC20",
    networkLabel: "TRON · TRC-20",
    address: "TDb4jeRHUNX34b4FcN2tDuT3QHUPxvkiRw",
  },
  {
    asset: "USDT",
    network: "ERC20",
    networkLabel: "Ethereum · ERC-20",
    address: "0x2a5cdcbe09d7c206506a334e9f185bd9bcf59292",
  },
  {
    asset: "ETH",
    network: "ETHEREUM",
    networkLabel: "Ethereum mainnet",
    address: "0x2a5cdcbe09d7c206506a334e9f185bd9bcf59292",
  },
  {
    asset: "LTC",
    network: "LITECOIN",
    networkLabel: "Litecoin mainnet",
    address: "LMSoWfBq1D4EQvTwH66NkniKQ1a22HMVpE",
  },
  {
    asset: "SOL",
    network: "SOLANA",
    networkLabel: "Solana mainnet · SOL",
    address: "4nM3KTboGxQww6z5631mdB8yKMSoitS5334PDAruPDkC",
  },
] as const;

export type CryptoDepositAsset =
  (typeof cryptoDepositAddresses)[number]["asset"];
export type CryptoDepositNetwork =
  (typeof cryptoDepositAddresses)[number]["network"];

export const cryptoNetworkConfig = {
  BITCOIN: {
    asset: "BTC",
    decimals: 8,
    confirmations: 3,
    explorerUrl: "https://blockstream.info/api",
  },
  BEP20: {
    asset: "USDT",
    decimals: 18,
    confirmations: 15,
    rpcUrl: "https://bsc-rpc.publicnode.com",
    chainId: "0x38",
    tokenContract: "0x55d398326f99059ff775485246999027b3197955",
  },
  TRC20: { asset: "USDT", decimals: 6 },
  ERC20: {
    asset: "USDT",
    decimals: 6,
    confirmations: 12,
    rpcUrl: "https://ethereum-rpc.publicnode.com",
    chainId: "0x1",
    tokenContract: "0xdac17f958d2ee523a2206206994597c13d831ec7",
  },
  ETHEREUM: {
    asset: "ETH",
    decimals: 18,
    confirmations: 12,
    rpcUrl: "https://ethereum-rpc.publicnode.com",
    chainId: "0x1",
  },
  LITECOIN: {
    asset: "LTC",
    decimals: 8,
    confirmations: 6,
    explorerUrl: "https://litecoinspace.org/api",
  },
  SOLANA: {
    asset: "SOL",
    decimals: 9,
    usdtDecimals: 6,
    usdtMint: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
    rpcUrl: "https://api.mainnet-beta.solana.com",
  },
} as const;

export const cryptoDepositTransferTopics = {
  evmErc20Transfer:
    "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
} as const;
