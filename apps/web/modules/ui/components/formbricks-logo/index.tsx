"use client";

import { useTranslation } from "react-i18next";

interface FormbricksLogoProps {
  readonly className?: string;
}

export const FormbricksLogo = ({ className }: FormbricksLogoProps) => {
  const { t } = useTranslation();

  return (
    <svg
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- an inline svg cannot be an <img>
      role="img"
      aria-label={t("workspace.formbricks_logo")}
      width="220"
      height="220"
      viewBox="0 0 220 220"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}>
      <path
        d="M39.1602 147.334H95.8321V175.67C95.8321 191.32 83.1457 204.006 67.4962 204.006C51.8466 204.006 39.1602 191.32 39.1602 175.67V147.334Z"
        fill="url(#paint0_linear_415_2)"
      />
      <path
        d="M39.1602 81.8071H152.504C168.154 81.8071 180.84 94.4936 180.84 110.143C180.84 125.793 168.154 138.479 152.504 138.479H39.1602V81.8071Z"
        fill="url(#paint1_linear_415_2)"
      />
      <path
        d="M39.1602 62.7322C39.1602 37.0773 59.9576 16.2798 85.6126 16.2798H152.504C168.154 16.2798 180.84 28.9662 180.84 44.6158C180.84 60.2653 168.154 72.9518 152.504 72.9518H39.1602V62.7322Z"
        fill="url(#paint2_linear_415_2)"
      />
      <mask
        id="mask0_415_2"
        style={{ maskType: "alpha" }}
        maskUnits="userSpaceOnUse"
        x="39"
        y="16"
        width="142"
        height="189">
        <path
          d="M39.1602 147.335H95.8321V175.671C95.8321 191.32 83.1457 204.007 67.4962 204.007C51.8466 204.007 39.1602 191.32 39.1602 175.671V147.335Z"
          fill="url(#paint3_linear_415_2)"
        />
        <path
          d="M39.1602 81.8081H152.504C168.154 81.8081 180.84 94.4946 180.84 110.144C180.84 125.794 168.154 138.48 152.504 138.48H39.1602V81.8081Z"
          fill="url(#paint4_linear_415_2)"
        />
        <path
          d="M39.1602 62.7322C39.1602 37.0773 59.9576 16.2798 85.6126 16.2798H152.504C168.154 16.2798 180.84 28.9662 180.84 44.6158C180.84 60.2653 168.154 72.9518 152.504 72.9518H39.1602V62.7322Z"
          fill="url(#paint5_linear_415_2)"
        />
      </mask>
      <g mask="url(#mask0_415_2)">
        <g filter="url(#filter0_d_415_2)">
          <mask
            id="mask1_415_2"
            style={{ maskType: "alpha" }}
            maskUnits="userSpaceOnUse"
            x="39"
            y="16"
            width="142"
            height="189">
            <path
              d="M39.1602 147.335H95.8321V175.671C95.8321 191.32 83.1457 204.007 67.4962 204.007C51.8466 204.007 39.1602 191.32 39.1602 175.671V147.335Z"
              fill="black"
              fillOpacity="0.1"
            />
            <path
              d="M39.1602 62.7322C39.1602 37.0773 59.9576 16.2798 85.6126 16.2798H152.504C168.154 16.2798 180.84 28.9662 180.84 44.6158C180.84 60.2653 168.154 72.9518 152.504 72.9518H39.1602V62.7322Z"
              fill="black"
              fillOpacity="0.1"
            />
            <path
              d="M39.1602 81.8081H152.504C168.154 81.8081 180.84 94.4946 180.84 110.144C180.84 125.794 168.154 138.48 152.504 138.48H39.1602V81.8081Z"
              fill="black"
              fillOpacity="0.1"
            />
          </mask>
          <g mask="url(#mask1_415_2)">
            <path
              d="M42.1331 -32.5321C64.3329 -54.1986 120.626 -32.5321 120.626 -32.5321H42.1331C36.6806 -27.2105 33.2847 -19.2749 33.2847 -7.76218C33.2847 50.6243 96.5317 71.8561 96.5317 112.55C96.5317 152.386 35.9231 176.962 33.3678 231.092H120.626C120.626 231.092 33.2847 291.248 33.2847 234.631C33.2847 233.437 33.3128 232.258 33.3678 231.092H-5.11523L2.41417 -32.5321H42.1331Z"
              fill="black"
              fillOpacity="0.1"
            />
          </g>
        </g>
        <g filter="url(#filter1_f_415_2)">
          <circle cx="21.4498" cy="179.212" r="53.13" fill="#00C4B8" />
        </g>
        <g filter="url(#filter2_f_415_2)">
          <circle cx="21.4498" cy="44.6163" r="53.13" fill="#00C4B8" />
        </g>
      </g>
      <defs>
        <filter
          id="filter0_d_415_2"
          x="34.5149"
          y="-11.5917"
          width="137.209"
          height="243.47"
          filterUnits="userSpaceOnUse"
          colorInterpolationFilters="sRGB">
          <feFlood floodOpacity="0" result="BackgroundImageFix" />
          <feColorMatrix
            in="SourceAlpha"
            type="matrix"
            values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 127 0"
            result="hardAlpha"
          />
          <feOffset dx="23.2262" />
          <feGaussianBlur stdDeviation="13.9357" />
          <feComposite in2="hardAlpha" operator="out" />
          <feColorMatrix type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0.25 0" />
          <feBlend mode="normal" in2="BackgroundImageFix" result="effect1_dropShadow_415_2" />
          <feBlend mode="normal" in="SourceGraphic" in2="effect1_dropShadow_415_2" result="shape" />
        </filter>
        <filter
          id="filter1_f_415_2"
          x="-78.1326"
          y="79.6296"
          width="199.165"
          height="199.165"
          filterUnits="userSpaceOnUse"
          colorInterpolationFilters="sRGB">
          <feFlood floodOpacity="0" result="BackgroundImageFix" />
          <feBlend mode="normal" in="SourceGraphic" in2="BackgroundImageFix" result="shape" />
          <feGaussianBlur stdDeviation="23.2262" result="effect1_foregroundBlur_415_2" />
        </filter>
        <filter
          id="filter2_f_415_2"
          x="-78.1326"
          y="-54.9661"
          width="199.165"
          height="199.165"
          filterUnits="userSpaceOnUse"
          colorInterpolationFilters="sRGB">
          <feFlood floodOpacity="0" result="BackgroundImageFix" />
          <feBlend mode="normal" in="SourceGraphic" in2="BackgroundImageFix" result="shape" />
          <feGaussianBlur stdDeviation="23.2262" result="effect1_foregroundBlur_415_2" />
        </filter>
        <linearGradient
          id="paint0_linear_415_2"
          x1="96.0786"
          y1="174.643"
          x2="39.1553"
          y2="174.873"
          gradientUnits="userSpaceOnUse">
          <stop offset="1" stopColor="#00C4B8" />
        </linearGradient>
        <linearGradient
          id="paint1_linear_415_2"
          x1="181.456"
          y1="109.116"
          x2="39.1602"
          y2="110.554"
          gradientUnits="userSpaceOnUse">
          <stop stopColor="#00DDD0" />
          <stop offset="1" stopColor="#01E0C6" />
        </linearGradient>
        <linearGradient
          id="paint2_linear_415_2"
          x1="181.456"
          y1="43.5891"
          x2="39.1602"
          y2="45.0264"
          gradientUnits="userSpaceOnUse">
          <stop stopColor="#00DDD0" />
          <stop offset="1" stopColor="#01E0C6" />
        </linearGradient>
        <linearGradient
          id="paint3_linear_415_2"
          x1="96.0786"
          y1="174.644"
          x2="39.1553"
          y2="174.874"
          gradientUnits="userSpaceOnUse">
          <stop stopColor="#00FFE1" />
          <stop offset="1" stopColor="#01E0C6" />
        </linearGradient>
        <linearGradient
          id="paint4_linear_415_2"
          x1="181.456"
          y1="109.117"
          x2="39.1602"
          y2="110.555"
          gradientUnits="userSpaceOnUse">
          <stop stopColor="#00FFE1" />
          <stop offset="1" stopColor="#01E0C6" />
        </linearGradient>
        <linearGradient
          id="paint5_linear_415_2"
          x1="181.456"
          y1="43.5891"
          x2="39.1602"
          y2="45.0264"
          gradientUnits="userSpaceOnUse">
          <stop stopColor="#00FFE1" />
          <stop offset="1" stopColor="#01E0C6" />
        </linearGradient>
      </defs>
    </svg>
  );
};
