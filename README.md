# OpenBridge

브라우저에서 코인과 출발 체인을 고르면, 보낼 수 있는 체인과 도착 토큰을 한 화면에서 비교할 수 있습니다. **지갑 없이도** CHZ를 Chiliz에서 Base로 보내는 경로와 수령 토큰을 살펴볼 수 있습니다.

[OpenBridge 열기](https://openbridge.parkyouonit.chatgpt.site/) · [화면별 사용법](docs/GUIDE.md) · [WalletConnect ID 발급](#walletconnect-project-id-발급과-설정) · [개발 안내](docs/DEVELOPMENT.md) · [MIT 라이선스](LICENSE)

| 1. 보낼 코인 고르기 | 2. 경로와 수령 토큰 확인하기 |
| :---: | :---: |
| [![OpenBridge 첫 화면에서 ETH, USDT, USDC, CHZ, SOL을 선택하는 모습](docs/images/home.jpg)](docs/images/home.jpg) | [![Chiliz에서 Base로 보내는 CHZ 공식 브릿지와 도착 토큰 주소](docs/images/route.jpg)](docs/images/route.jpg) |

> [거래 서명 잠금 모드로 체험하기](https://openbridge.parkyouonit.chatgpt.site/?walletTest=1)에서 사진과 같은 화면을 열 수 있습니다. 실제 거래 없이 경로를 확인해 보세요.

## CHZ로 경로 찾아보기

1. **보낼 코인**에서 `CHZ`를 고르고 **출발 체인**에서 `Chiliz`의 **네이티브** 항목을 선택합니다.
2. **도착 체인**에서 `Base`를 고릅니다. **Chiliz 공식 브릿지** 카드에 `LayerZero · OFT`가 표시됩니다.
3. 카드의 **주소 확인**을 펼쳐 Base에서 받을 CHZ의 전체 주소와 발행 구분을 확인합니다. **선택**을 누르면 앱 안에서 해당 경로의 전송 화면이 열립니다.

경로에 따라 수량, 수수료, 전송 한도 또는 수령 절차가 달라집니다. 목록에 후보가 있어도 현재 전송 가능 여부는 견적과 계약 확인 결과에 따라 달라집니다.

## 어떤 차이를 확인할 수 있나요?

| 확인할 내용 | 화면에서 볼 곳 |
| --- | --- |
| 같은 이름의 코인이 여러 개일 때 | 체인, 발행처, 전체 토큰 주소를 대조합니다. 공식 발행을 먼저 표시하고 미검증은 기본으로 숨깁니다. |
| 도착 코인이 달라질 때 | 경로별로 수령 티커, 발행 구분, 주소를 확인합니다. 계약 주소가 미확정이면 경로 조회 단계에서 다시 확인합니다. |
| 다른 체인을 거칠 때 | 경유 체인과 단계별 수령 토큰을 확인합니다. 첫 단계의 입금을 확인한 후 다음 단계를 진행합니다. |
| 같은 체인에서 변환할 때 | 지원하는 주소에만 랩·언랩이 표시됩니다. 예를 들어 Ethereum의 ETH와 WETH를 서로 바꿀 수 있습니다. |

체인 공식 브릿지와 LayerZero OFT, Stargate, Chainlink CCIP, Wormhole, Circle CCTP 등의 경로를 지원합니다. LI.FI와 deBridge 등 교환이 포함될 수 있는 경로는 견적에서 받을 자산과 수량을 확인하세요.

## 내 컴퓨터에서 실행하기

Node.js 24와 npm을 사용합니다. 별도 서버나 프로젝트 ID 없이도 경로를 탐색할 수 있습니다.

```sh
git clone https://github.com/parkyouonit/OpenBridge.git
cd OpenBridge
npm ci
npm run dev
```

[서명 잠금 모드로 열기](http://127.0.0.1:4193/?walletTest=1) · [일반 화면 열기](http://127.0.0.1:4193/)

웹 서버는 `4193` 포트를 사용합니다. 종료하려면 터미널에서 `Ctrl+C`를 누르세요. `npm run build`로 `dist/`를 만든 뒤 `npm test`를 실행하면 배포 파일까지 검사합니다.

## WalletConnect Project ID 발급과 설정

**공개 사이트를 이용하는 분은 발급할 필요가 없습니다.** 직접 호스팅하면서 WalletConnect로 외부 지갑을 연결하려는 운영자만 아래 단계를 진행하세요. 설정을 생략해도 코인과 경로를 조회하고 브라우저에서 감지한 지갑을 사용할 수 있습니다.

### 1. 내 프로젝트 만들기

1. [WalletConnect Dashboard](https://dashboard.walletconnect.com/)에 로그인합니다. 계정이 없으면 먼저 가입합니다. 이 배포용 프로젝트를 이미 만들었다면 프로젝트 목록에서 해당 앱을 열고 3단계로 이동하세요.
2. **Projects**에서 프로젝트 추가를 선택합니다. 이름을 입력하고 **App** 유형으로 만듭니다. OpenBridge는 사용자의 지갑을 연결하는 웹 앱입니다. **Wallet** 유형은 지갑 자체를 개발하는 경우에 사용합니다.
3. 프로젝트를 열고 **Project ID** 옆의 복사 버튼을 누릅니다. OpenBridge는 영문 `a`~`f`와 숫자로 구성된 32자리 값을 읽습니다. 지갑 주소나 개인키를 넣지 마세요.

메뉴 위치가 다르면 [공식 프로젝트 생성 예시](https://walletconnect.com/blog/meet-the-new-walletconnect-dashboard)와 [새 대시보드 안내](https://walletconnect.com/blog/introducing-the-redesigned-walletconnect-dashboard)를 참고하세요.

### 2. 내 사이트 주소만 허용하기

앱 프로젝트의 **Configuration**에서 허용 도메인 설정을 찾습니다. **Allowlist**에 본인이 배포할 HTTPS 주소를 등록하고 저장합니다. 같은 주소를 아래 환경변수에도 사용합니다. 예를 들어 실제 페이지가 `https://bridge.example.org/?walletTest=1`이라면 주소는 `https://bridge.example.org`입니다. 비표준 포트는 포함하고 경로와 마지막 슬래시는 뺍니다.

허용 목록을 비워 두면 다른 출처에서도 ID를 사용할 수 있습니다. 변경 사항이 반영되기까지 약 15분 걸릴 수 있습니다. [Reown의 허용 목록 안내](https://docs.reown.com/cloud/relay)를 참고하세요.

### 3. 빌드에 두 값 넣기

처음 설정할 때 `package.json` 옆에 있는 [`.env.example`](.env.example)을 `.env.local`로 복사합니다. 기존 파일이 있다면 두 항목만 추가하거나 수정하세요.

```dotenv
VITE_WALLETCONNECT_PROJECT_ID=여기에_복사한_Project_ID
VITE_WALLETCONNECT_ORIGIN=https://bridge.example.org
```

두 예시 값을 본인의 ID와 주소로 바꿉니다. 호스팅 업체에서 소스를 빌드한다면 해당 서비스의 **빌드 환경변수**에 같은 이름으로 두 값을 등록합니다. `.env.local`은 Git에 올리지 마세요. 프로젝트 ID는 빌드한 웹페이지에서 읽을 수 있으므로 Reown의 허용 목록도 설정해야 합니다.

### 4. 배포 후 확인하기

```sh
npm run build
npm test
```

`dist/`의 내용을 등록한 사이트에 배포합니다. 배포 주소에서 **EVM 지갑 선택 → WalletConnect**가 보이는지 확인하세요. 메뉴를 확인하는 데 송금이나 서명은 필요하지 않습니다.

| 증상 | 확인할 항목 |
| --- | --- |
| 로컬에서는 WalletConnect가 안 보임 | 이 앱은 등록한 HTTPS 주소에서만 해당 메뉴를 켭니다. 로컬에서는 확장 지갑이나 지갑 앱의 브라우저를 사용하세요. |
| 배포 주소에서도 메뉴가 안 보임 | ID 길이, 주소의 `www`와 포트, 환경변수를 넣은 시점이 빌드 전인지 확인한 뒤 다시 빌드합니다. |
| 메뉴는 보이는데 중계 연결이 거절됨 | 복사한 ID의 프로젝트와 허용 목록을 수정한 프로젝트가 같은지, 실제 방문 주소가 등록된 주소와 일치하는지 확인합니다. |

## 지갑과 기록

**내 브릿지 기록**은 이 브라우저의 로컬 저장소에 출발 지갑별로 남습니다. 다른 브라우저나 기기에 자동으로 옮겨지지 않습니다. 사이트 데이터를 지우기 전에는 진행 중인 거래의 해시를 따로 보관하세요.

전송은 연결한 지갑에서 서명합니다. 개인키나 복구 문구를 앱에 입력하지 마세요. 잔액이나 진행 상태를 조회하면 공개 지갑 주소와 거래 해시가 해당 네트워크의 RPC 또는 조회 서비스에 전달될 수 있습니다.

## 라이선스

OpenBridge의 프로젝트 코드와 문서는 [MIT License](LICENSE)를 따릅니다. 외부 라이브러리, 체인·토큰 아이콘, 지갑 로고에는 각 권리자의 조건이 적용됩니다.
