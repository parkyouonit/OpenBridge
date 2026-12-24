# OpenBridge 실행과 코드 구조

[프로젝트 소개](../README.md) · [화면별 사용법](GUIDE.md)

## 처음 실행하기

Node.js 24와 npm을 사용합니다. 별도 API 서버나 지갑 설정 없이 코인과 경로를 탐색할 수 있습니다.

```sh
npm ci
npm run build
npm test
npm run preview
```

[로컬 미리보기](http://127.0.0.1:4193/?walletTest=1)에서 **거래 서명 잠금**을 확인합니다. 개발 중에는 미리보기를 종료하고 같은 포트에서 `npm run dev`를 실행하세요. 테스트가 `dist/` 안의 파일까지 검사하므로 소스를 변경한 뒤에는 빌드를 먼저 실행합니다.

정적 호스팅에는 `dist/` 안의 파일만 올립니다. 사이트 루트에서 `/chains.json`과 아이콘 파일을 불러올 수 있어야 합니다. 개인 설정이나 배포 도구의 프로젝트 파일은 필요 없습니다.

## WalletConnect 설정

처음 설정한다면 [프로젝트 생성부터 배포 확인까지](../README.md#walletconnect-project-id-발급과-설정)를 따라 하세요.

[WalletConnect Dashboard](https://dashboard.walletconnect.com/)에서 본인의 **App** 프로젝트를 열거나 만듭니다. `.env.example`을 `.env.local`로 복사한 다음, 두 환경변수에 발급받은 프로젝트 ID와 실제 배포 주소를 넣습니다.

```dotenv
VITE_WALLETCONNECT_PROJECT_ID=
VITE_WALLETCONNECT_ORIGIN=https://bridge.example.org
```

예시 주소는 본인 도메인으로 바꾸세요. 경로, 끝의 슬래시, 와일드카드를 넣지 마세요. 비표준 포트를 사용한다면 포트까지 적습니다. 두 값 중 하나라도 없으면 WalletConnect가 꺼집니다.

1. [Reown의 허용 목록 안내](https://docs.reown.com/cloud/relay)에 따라 해당 프로젝트의 **Allowlist**에 같은 HTTPS 주소를 등록합니다. 클라이언트의 주소 검사는 이 앱에만 적용됩니다. 다른 앱이 프로젝트 ID를 사용하는 것을 막으려면 중계 서비스에서도 제한해야 합니다.
2. 설정 변경 후 다시 빌드합니다. 프로젝트 ID는 브라우저가 읽을 수 있습니다. 빌드 변수에 개인키, 복구 문구, 인증 토큰을 넣지 마세요.
3. 주소가 다르거나 로컬 환경인 경우에는 지갑 확장 프로그램이나 지갑 앱 내 브라우저를 사용합니다. 외부 지갑 연결을 테스트할 때는 서명 요청을 승인하기 전에 계정과 네트워크를 확인하세요.

## 경로가 만들어지는 과정

| 단계 | 관련 코드 | 확인할 점 |
| --- | --- | --- |
| 목록 불러오기 | [useFinderCatalog.ts](../src/components/useFinderCatalog.ts) | 목록 갱신과 일부 조회 실패를 처리합니다. |
| 코인 고르기 | [coinDirectory.ts](../src/lib/coinDirectory.ts) | 이름으로 후보를 묶고, 출발 체인과 주소로 보낼 자산을 확정합니다. |
| 발행 구분 | [assetIdentity.ts](../src/lib/assetIdentity.ts) | 출발 자산과 도착 자산의 발행 근거를 각각 확인합니다. |
| 경로 비교 | [bridgeFinder.ts](../src/lib/bridgeFinder.ts) · [BridgeFinder.tsx](../src/components/BridgeFinder.tsx) | 선택한 주소에 맞는 직접 경로와 경유 경로를 보여줍니다. |
| 같은 체인에서 변환 | [wrapCatalog.ts](../src/lib/wrapCatalog.ts) | 지원하는 랩·언랩 쌍과 변환 방향을 확인합니다. |
| 기록 확인 | [bridgeHistorySync.ts](../src/lib/bridgeHistorySync.ts) | 현재 브라우저에 저장한 거래 중 연결된 지갑의 기록을 표시합니다. |

## 변경 후 확인하기

- [CHZ 예시](GUIDE.md)로 Chiliz에서 Base로 가는 경로를 고르고 도착 주소를 펼칩니다. 같은 티커의 다른 출발 주소를 선택했을 때 이전 선택이 남지 않는지 확인합니다.
- ETH와 WETH 변환을 확인한 다음 출발 체인을 바꿔 변환 후보가 바뀌는지 확인합니다.
- `node --test tests/relay-origin.test.mjs`로 허용 주소, 유사 도메인, 다른 포트, 잘못된 프로젝트 ID를 검사합니다. 테스트에는 가상 ID를 사용합니다.
- `npm audit`와 `npm audit --omit=dev`로 개발 도구를 포함한 결과와 실행 의존성의 결과를 각각 확인합니다. SDK를 교체하면 빌드와 전체 테스트를 다시 실행하세요.
