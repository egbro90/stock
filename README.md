# 주식 대시보드 (토스증권 Open API)

토스증권 Open API로 종목 검색·시세·차트, 랭킹, 지수, 환율, 보유자산을 보는 **보기 전용** 로컬 대시보드입니다.
주문 기능은 없습니다. 정보 제공용이며 투자 권유가 아닙니다.

## 구조

```
브라우저 ──> 로컬 Node 서버(server.js, 127.0.0.1:4300) ──> https://openapi.tossinvest.com
            (public/ 화면 + /api/* 중계)      키는 .env 에만 있음
```

토스증권 Open API는 **허용 목록에 등록한 IP에서만** 호출되고 키를 브라우저에 노출하면 안 되기 때문에,
로컬 서버가 키를 들고 대신 호출합니다. 그래서 GitHub Pages 같은 정적 호스팅으로는 동작하지 않습니다.

- 외부 패키지 없음. Node 14 이상이면 `npm install` 없이 실행됩니다.
- 상세 차트는 [TradingView Lightweight Charts™](https://www.tradingview.com/lightweight-charts/) v5.4.0(Apache-2.0)을 `public/vendor/`에 넣어 씁니다. CDN을 쓰지 않습니다.
- 토큰은 클라이언트당 1개만 유효하므로 서버가 하나를 메모리에 캐시해 재사용하고, 만료·무효 시에만 다시 받습니다.
- 429(호출 한도 초과)를 받으면 `Retry-After`만큼 기다렸다가 다시 시도합니다. 시세는 짧게 캐시해 호출 수를 줄입니다.

## 실행

```bash
cp .env.example .env     # 그다음 .env 에 TOSS_CLIENT_ID, TOSS_CLIENT_SECRET 입력
npm start                # http://localhost:4300
```

키 발급: 토스증권 WTS **설정 > Open API**에서 클라이언트 ID·시크릿을 받고, 이 컴퓨터의 공인 IP를 허용 목록에 추가합니다.

키가 없으면 서버는 그대로 뜨고, 화면에 "토스증권 Open API 키를 .env에 넣어 주세요" 안내가 나옵니다.

키 없이 화면만 보고 싶다면 예시 데이터 모드를 쓰세요. 숫자는 무작위 값이며 실제 시세가 아닙니다.

```bash
npm run demo
```

## 설정 (`config.json`)

| 항목 | 설명 |
| --- | --- |
| `defaultSymbol` | 처음 열 때 차트에 보여 줄 종목. 국내는 6자리 종목코드(예: `005930`), 미국은 티커(예: `AAPL`) |
| `searchMarkets` | 종목 검색 대상 시장. 기본 `KOSPI`, `KOSDAQ`, `NASDAQ` (`NYSE`, `AMEX`, `KR_ETC`, `US_ETC` 추가 가능) |
| `indices` | 상단 지수. 지원: `KOSPI`, `KOSDAQ`, `KR_BOND_2Y`·`3Y`·`5Y`·`10Y`·`20Y`·`30Y` |
| `rankingTypes` | 랭킹 탭. `MARKET_TRADING_AMOUNT`, `MARKET_TRADING_VOLUME`, `TOP_GAINERS`, `TOP_LOSERS`, `TOSS_SECURITIES_TRADING_AMOUNT`, `TOSS_SECURITIES_TRADING_VOLUME` |
| `refreshSeconds` | 자동 새로고침 간격(초) |
| `port` | 서버 포트 (`.env`의 `PORT`가 우선) |

마지막으로 본 종목은 브라우저(localStorage)에 저장되어, 다음에 열 때 그 종목부터 보입니다.

## 화면 구성

- 지수(코스피·코스닥)와 원/달러 환율
- 헤더 검색창: 코스피·코스닥·나스닥 전체 종목을 이름이나 코드로 검색 (방향키·Enter 지원)
- 종목 차트: 검색한 종목의 현재가, 전일 대비, 시가·고가·저가와 차트 (1일 분봉, 1개월·3개월·6개월·1년 일봉)
- 상세 차트(전체 화면): 캔들·거래량, 이동평균 5·20·60·120, 일목균형표(전환 9·기준 26·선행 52·이동 26, 구름 포함), 윌리엄스 프랙탈(좌우 2봉, 고점 ▲·저점 ▼), 1·5·15·60분봉과 일·주·월봉, 휠 확대·드래그 이동, 왼쪽 끝으로 가면 과거 데이터 추가 로드, 10초마다 최신 봉 갱신
- 랭킹: 거래대금·거래량·상승률·하락률, 국내/해외
- 보유자산: 평가금액, 총 손익, 오늘 손익, 종목별 손익 (계좌 조회 권한 필요)

랭킹이나 보유자산의 종목을 누르면 위 차트에서 그 종목을 볼 수 있습니다.
화면은 `refreshSeconds`(기본 10초)마다 자동으로 새로고침되며, 다른 탭을 보고 있을 때는 멈춥니다.

전일 대비 값은 현재가와 일봉의 전일 종가로 계산합니다.

종목 검색 목록은 서버가 켜질 때 시장별 전체 종목을 받아 메모리에 두고 하루에 한 번 새로 받습니다.
같은 정도로 맞는 종목이 여럿이면 거래대금 상위 종목이 먼저 나옵니다.

## 서버 API

| 경로 | 설명 |
| --- | --- |
| `GET /api/status` | 키 설정 여부, 기본 설정 |
| `GET /api/quotes?symbols=005930,AAPL` | 종목 시세 |
| `GET /api/candles?symbol=005930&interval=1d&count=120` | 차트 (`1m`/`1d`, 최대 400개) |
| `GET /api/chart?symbol=005930&tf=1w&before=…` | 상세 차트 봉 (`1m` `5m` `15m` `60m` `1d` `1w` `1mo`). 토스 API는 1분봉·일봉만 주므로 나머지는 서버에서 묶어 만듭니다. `nextBefore`로 과거 페이지 조회 |
| `GET /api/indices` | 지수 |
| `GET /api/rankings?type=TOP_GAINERS&market=KR&count=10` | 랭킹 |
| `GET /api/exchange-rate` | USD/KRW 환율 |
| `GET /api/holdings` | 보유자산 |
| `GET /api/search?q=삼성&limit=12` | 종목 검색 (이름·코드) |

## 보안

- `.env`는 `.gitignore`에 들어 있습니다. 키를 코드, 커밋, 채팅에 남기지 마세요.
- 서버는 `127.0.0.1`에만 열려 있어 같은 네트워크의 다른 기기에서는 접속할 수 없습니다.
- 키가 외부에 노출됐다면 토스증권에서 바로 재발급하세요.

## 라이선스 고지

상세 차트에 TradingView Lightweight Charts™를 사용합니다. Copyright © TradingView, Inc. Apache License 2.0 (`public/vendor/lightweight-charts/LICENSE`). 차트 안의 TradingView 로고와 화면 하단 링크는 라이선스 요구 사항이라 지우면 안 됩니다.
