let sieve n =
  let is_prime = Array.make (n + 1) true in
  is_prime.(0) <- false;
  is_prime.(1) <- false;
  for i = 2 to n do
    if is_prime.(i) then begin
      let j = ref (i * i) in
      while !j <= n do
        is_prime.(!j) <- false;
        j := !j + i
      done
    end
  done;
  let acc = ref [] in
  for i = n downto 2 do
    if is_prime.(i) then acc := i :: !acc
  done;
  !acc
let () = print_endline (String.concat " " (List.map string_of_int (sieve 30)))
