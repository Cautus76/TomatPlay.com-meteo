import React from 'react';

interface WeatherIconProps {
  symbolCode: string;
  size?: number;
  className?: string;
}

export const WeatherIcon: React.FC<WeatherIconProps> = ({
  symbolCode,
  size = 24,
  className = '',
}) => {
  const isNight = symbolCode.includes('_night');
  const base = symbolCode.replace(/_(day|night|polartwilight)$/, '');

  const hasThunder = base.includes('thunder');
  const hasSnow = base.includes('snow');
  const hasSleet = base.includes('sleet');
  const hasRain = base.includes('rain') || hasSleet;
  const isFog = base === 'fog';
  const isClear = base === 'clearsky';
  const isFair = base === 'fair';
  const isPartly = base === 'partlycloudy';
  const isCloudy = base === 'cloudy';
  const isHeavy = base.includes('heavy');
  const isShowers = base.includes('showers');

  const showSunOrMoon = isClear || isFair || isPartly || isShowers;
  const showCloud = !isClear && !isFog;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      {/* Sun or Moon */}
      {showSunOrMoon && !isNight && (
        <g transform={isClear ? 'translate(0,0)' : 'translate(-3,-3) scale(0.78)'}>
          <circle cx="16" cy="16" r="5.5" fill="#FBBF24" />
          <g stroke="#FBBF24" strokeWidth="1.8" strokeLinecap="round">
            <line x1="16" y1="6.5" x2="16" y2="8.5" />
            <line x1="16" y1="23.5" x2="16" y2="25.5" />
            <line x1="6.5" y1="16" x2="8.5" y2="16" />
            <line x1="23.5" y1="16" x2="25.5" y2="16" />
            <line x1="9.3" y1="9.3" x2="10.7" y2="10.7" />
            <line x1="21.3" y1="21.3" x2="22.7" y2="22.7" />
            <line x1="22.7" y1="9.3" x2="21.3" y2="10.7" />
            <line x1="10.7" y1="21.3" x2="9.3" y2="22.7" />
          </g>
        </g>
      )}

      {showSunOrMoon && isNight && (
        <g transform={isClear ? 'translate(0,0)' : 'translate(-2,-3) scale(0.82)'}>
          <path
            d="M20.5 18.8A6.5 6.5 0 0 1 13.2 11.5a6.5 6.5 0 1 0 7.3 7.3Z"
            fill="#E2E8F0"
          />
        </g>
      )}

      {/* Fog */}
      {isFog && (
        <g stroke="#94A3B8" strokeWidth="2" strokeLinecap="round">
          <line x1="6" y1="11" x2="26" y2="11" />
          <line x1="4.5" y1="16" x2="27.5" y2="16" />
          <line x1="7.5" y1="21" x2="24.5" y2="21" />
        </g>
      )}

      {/* Cloud */}
      {showCloud && (
        <path
          d={
            isFair
              ? 'M14 21.5h10.2a3.3 3.3 0 0 0 .3-6.58A4.6 4.6 0 0 0 15.6 14a3.5 3.5 0 0 0-1.6 7.5Z'
              : 'M9 21.5h14.2a4.3 4.3 0 0 0 .4-8.58A6 6 0 0 0 12 11.7a4.6 4.6 0 0 0-3 9.8Z'
          }
          fill={isCloudy || hasRain || hasSnow ? '#94A3B8' : '#CBD5E1'}
        />
      )}

      {/* Rain drops */}
      {hasRain && !hasThunder && (
        <g stroke="#38BDF8" strokeWidth="1.9" strokeLinecap="round">
          <line x1="11.5" y1="24" x2="10.2" y2="27.5" />
          <line x1="16.5" y1="24" x2="15.2" y2="27.5" />
          {(isHeavy || !hasSleet) && <line x1="21.5" y1="24" x2="20.2" y2="27.5" />}
        </g>
      )}

      {/* Snowflakes */}
      {hasSnow && (
        <g fill="#E0F2FE">
          <circle cx="11.5" cy="25.5" r="1.4" />
          <circle cx="16.5" cy="26.8" r="1.4" />
          <circle cx="21.5" cy="25.5" r="1.4" />
          {isHeavy && <circle cx="14" cy="29" r="1.2" />}
        </g>
      )}

      {/* Sleet (mixed snow dot + rain line) */}
      {hasSleet && (
        <g>
          <circle cx="19" cy="26.2" r="1.4" fill="#E0F2FE" />
        </g>
      )}

      {/* Thunder bolt */}
      {hasThunder && (
        <path
          d="M16.8 21.5L13.5 26h3l-1 4 4.2-5h-3l1.1-3.5Z"
          fill="#FBBF24"
        />
      )}
    </svg>
  );
};
